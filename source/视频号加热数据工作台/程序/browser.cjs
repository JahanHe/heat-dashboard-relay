#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const readWindow=require('./read-window.cjs');
const embedded=require('./embedded-browser.cjs');
const home = 'https://channels.weixin.qq.com/promote/pages/platform/home';
const profile = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'WeixinPromoteBrowser')
  : path.join(os.homedir(), 'Library/Application Support/WeixinPromoteBrowser');
const runtime = path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
function browserDriver(){
  try{return require('playwright').chromium;}
  catch(error){
    if(process.env.WX_WORKBENCH_RELEASE==='1'||error.code!=='MODULE_NOT_FOUND')throw error;
    return require(runtime).chromium;
  }
}

async function attach(worker=false) {
  const [port, endpoint] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/);
  if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[\da-f-]+$/i.test(endpoint)) throw Error('浏览器连接信息已失效');
  // 采集连接只等待自己创建的后台页，避免常驻建单页无响应时阻塞全部读取。
  const ws=new WebSocket('ws://127.0.0.1:'+port+endpoint);
  const transport={
    setup(){
      ws.onmessage=({data})=>{
        const msg=JSON.parse(data);
        if(!msg.sessionId&&msg.method==='Target.attachedToTarget'){
          const {targetInfo:t,sessionId}=msg.params;
          if(t.type==='page'&&(worker?!t.url.startsWith('about:blank#weixin-promote-'):t.url.startsWith('https://channels.weixin.qq.com/promote/pages/platform/create-order'))){
            if(msg.params.waitingForDebugger)ws.send(JSON.stringify({id:-1,sessionId,method:'Runtime.runIfWaitingForDebugger'}));
            ws.send(JSON.stringify({id:-2,method:'Target.detachFromTarget',params:{sessionId}}));
            return;
          }
        }
        if(msg.id!==-1&&msg.id!==-2)transport.onmessage(msg);
      };
      ws.onclose=()=>transport.onclose?.();
    },
    send(msg){ws.send(JSON.stringify(msg))},
    close(){ws.close()}
  };
  await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=()=>reject(Error('专用 Chrome 未连接'))});
  transport.setup();
  return browserDriver().connectOverCDP(transport,{timeout:9000,noDefaults:true}).catch(e=>{ws.close();throw e});
}

async function connect(until=readWindow.deadline()) {
  readWindow.check(until);
  if (embedded.enabled()) {
    const browser=await embedded.attach(browserDriver());
    try {readWindow.check(until);return browser;}
    catch(error){await browser.close();throw error;}
  }
  if(process.env.WX_WORKBENCH_RELEASE==='1')throw Error('当前实例的内嵌官网尚未连接，请重新打开此实例。');
  try { return await attach(); } catch {}
  await fs.mkdir(profile, { recursive: true, mode: 0o700 });
  readWindow.check(until);
  const args = ['--user-data-dir=' + profile, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--no-first-run', '--no-default-browser-check', until?'about:blank':home];
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const candidates = ['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe'].flatMap(file => roots.map(root => path.join(root,file)));
    const executable = candidates.find(file => require('node:fs').existsSync(file));
    if (!executable) throw Error('请先安装 Chrome 或 Microsoft Edge，再连接加热官网。');
    const child = spawn(executable, ['--start-minimized', ...args], {stdio:'ignore', detached:true, windowsHide:true});
    await new Promise((resolve, reject) => {child.once('spawn',resolve); child.once('error',reject);});
    child.unref();
  } else {
    const candidates = ['/Applications/Google Chrome.app','/Applications/Microsoft Edge.app'];
    const app = candidates.find(file => require('node:fs').existsSync(file)) || 'Google Chrome';
    execFileSync('open', ['-g', '-j', '-na', app, '--args', ...args]);
  }
  for (let attempt = 0; attempt < 35; attempt++) {
    await sleep(300);
    readWindow.check(until);
    try { return await attach(); } catch {}
  }
  throw Error('专用 Chrome 未就绪。请关闭加热平台专用窗口，再运行登录。');
}

async function backgroundPage(context, {operator=false,loginChallenge=false,readUntil=readWindow.deadline()}={}) {
  readWindow.check(readUntil);
  if (operator && embedded.enabled()) return embedded.operator(context);
  // 标记只用于匹配本次新开的空标签，并发采集和用户自己开的标签互不干扰。
  const url = 'about:blank#weixin-promote-' + randomUUID();
  let page, session, targetId;
  try {
    if (embedded.enabled()) {
      page=await embedded.worker(context,url);
    } else {
      const anchor=context.pages()[0];
      session=anchor?await context.newCDPSession(anchor):await context.browser().newBrowserCDPSession();
      const browserContextId=anchor?(await session.send('Target.getTargetInfo')).targetInfo.browserContextId:undefined;
      ({targetId}=await session.send('Target.createTarget',{url,browserContextId,background:true}));
      page=context.pages().find(p=>p.url()===url) ??
        await context.waitForEvent('page',{predicate:p=>p.url()===url,timeout:10000});
    }
    if (!operator) {
      await readWindow.protect(page,readUntil);
      // A redirected data tab can report the login URL without starting a competing promotion QR session.
      if(!loginChallenge)await page.route(/^https:\/\/channels\.weixin\.qq\.com\/promote\/pages\/platform\/login-iframe(?:[?#]|$)/,route=>route.abort());
      const tagWorker = () => {window.__weixinPromoteWorkerTab = true;};
      await page.addInitScript(tagWorker);
      await page.evaluate(tagWorker);
      await require('./payment-guard.cjs').install(page);
    }
    // 仅让工作标签运行交互所需的动画帧。这个会话随标签或连接关闭，不切换真实窗口焦点。
    const worker = await context.newCDPSession(page);
    await worker.send('Emulation.setFocusEmulationEnabled', {enabled: true});
    return page;
  } catch (error) {
    if (targetId) await session.send('Target.closeTarget', {targetId}).catch(() => {});
    else if (page) await page.close().catch(()=>{});
    throw error;
  } finally {
    await session?.detach().catch(() => {});
  }
}

async function official(){
 const b=await connect();
 try{
  const ctx=b.contexts()[0];
  const tab=ctx.pages().find(p=>/^https:\/\/channels\.weixin\.qq\.com\/(login\.html|promote\/pages\/platform\/home)([?#]|$)/.test(p.url()));
  if(tab){await tab.bringToFront();return}
  const session=await b.newBrowserCDPSession();
  await session.send('Target.createTarget',{url:home,background:false});
 }finally{await b.close()}
}
module.exports={attach,backgroundPage,official};
