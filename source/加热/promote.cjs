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

async function attach() {
  const [port, endpoint] = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/);
  if (!/^\d+$/.test(port) || !/^\/devtools\/browser\/[\da-f-]+$/i.test(endpoint)) throw Error('浏览器连接信息已失效');
  return browserDriver().connectOverCDP('ws://127.0.0.1:' + port + endpoint, { timeout: 1800, noDefaults: true });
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

function scopeMenu(page) {
  return page.locator('#menuBar > li').evaluateAll(items => items.map(item => ({
    name: item.querySelector(':scope > a').textContent.trim(),
    pages: [...item.querySelectorAll(':scope > ul > li > a')].map(link => link.textContent.trim())
  })));
}

async function dashboard(page) {
  const card = page.locator('.finder-card').filter({ has: page.getByText('今日数据', { exact: true }) });
  await card.getByText(/\d{2}:\d{2}:\d{2}更新/).waitFor();
  const data = await card.evaluate(card => {
    const first = [...card.querySelectorAll('span')].find(el => el.textContent.trim() === '加热中订单数');
    if (!first) throw Error('首页缺少加热中订单数');
    return {
      updated: card.querySelector('.finder-card-title').innerText.match(/(\d{2}:\d{2}:\d{2})更新/)[1],
      scope: card.querySelector('.finder-card-title .finder-ui-desktop-popover__desc')?.textContent.trim(),
      metrics: [...first.parentElement.parentElement.children].map(el => {
        const [name, value, comparedWith, change] = el.innerText.trim().split(/\n+/);
        if (!name || !value || !/\d/.test(value)) throw Error('有指标未加载，请重新读取');
        return { name, value, ...(change && { comparedWith, change }) };
      })
    };
  });
  const account = await require('./desktop/account-id.cjs').readPageAccount(page);
  if (!data.metrics.length || !data.scope) throw Error('首页统计范围或数据未返回');
  return { account, captured: new Date().toISOString(), source: home, ...data };
}

async function readView(page, name) {
  const groups = await scopeMenu(page);
  const group = groups.find(item => item.pages.includes(name) || (!item.pages.length && item.name === name));
  if (!group) throw Error('请输入 menu 返回的具体页面名');
  if (name !== '首页') {
    // Folded menus hide their text but keep the parent link clickable.
    const link = page.locator('#menuBar > li > a').filter({ has: page.getByText(group.name, { exact: true }) });
    await link.click();
    if (group.pages.length) {
      const child = page.locator('#menuBar a:visible').filter({ hasText: name });
      await child.click();
    }
    await page.waitForURL(url => url.origin === new URL(home).origin && url.pathname !== new URL(home).pathname);
  }
  await page.waitForLoadState('networkidle', { timeout: 18000 });
  const body = (await page.locator('#container-wrap').innerText()).trim();
  const panels = [];
  for (const frame of page.frames().filter(f => f.parentFrame())) {
    const element = await frame.frameElement();
    if (await element.isVisible()) {
      const panel = (await frame.locator('body').innerText()).trim();
      if (panel) panels.push(panel);
    }
  }
  if (!body && !panels.length) throw Error('页面正文未就绪');
  return { name, source: page.url().split('?')[0], captured: new Date().toISOString(), body, panels };
}

async function readOrderFields(page, id, timeout = 12000) {
  const body = page.locator('#container-wrap');
  const rows = body.locator('.finder-card .grid > div:visible');
  const number = rows.filter({ has: page.getByText('订单号', { exact: true }) });
  const expand = body.getByText('展开详情', { exact: true }).filter({ visible: true });
  await number.or(expand).first().waitFor({ timeout });
  if (!await number.count()) await expand.click({ timeout });
  await number.first().locator(':scope > :last-child').filter({ hasText: /\d{10}_\d+/ }).waitFor({ timeout });
  if (await number.count() !== 1) throw Error('详情页显示多个订单号，无法核实指定原单');
  const fields = await rows.evaluateAll(rows =>
    Object.fromEntries(rows.filter(r => r.children.length === 2 && r.firstElementChild.innerText)
      .map(r => [r.firstElementChild.innerText.trim(), r.lastElementChild.innerText.trim()])));
  if (fields['订单号'] !== id) throw Error('详情页的订单号与指定编号不一致');
  return fields;
}

async function readVideoOrder(page, id) {
  if (!/^\d{10}_\d+$/.test(id)) throw Error('请提供标准短视频订单列表里的完整订单号');
  const url = new URL('short-video/detail', home);
  url.search = new URLSearchParams({ promotionId: id, from: 'OrderList' });
  await page.goto(url.href, { waitUntil: 'domcontentloaded' });
  const fields = await readOrderFields(page, id);
  const body = page.locator('#container-wrap');
  const effects = body.locator('.metrics-panel');
  await effects.locator('.d-box .value').first().waitFor();
  const metrics = await effects.locator('.d-box').evaluateAll(boxes => boxes.map(b => {
    const label = b.querySelector('.label');
    return { name: label?.innerText.trim() || ({ 'i-weui:heart-regular': '爱心赞数', 'i-weui:thumb-regular': '拇指赞数' })[label?.querySelector('i')?.className] || null,
      value: b.querySelector('.value')?.innerText.trim().replace(/\n/g,'') };
  }));
  const spending = await body.locator('.finder-card .d-box').evaluateAll(boxes =>
    Object.fromEntries(boxes.filter(b => ['订单消耗', '下单金额'].includes(b.querySelector('.label')?.innerText.trim()))
      .map(b => [b.querySelector('.label').innerText.trim(), b.querySelector('.value').innerText.trim().replace(/\n/g, '')])));
  return { source: url.href, captured: new Date().toISOString(), fields, spending, metrics };
}

const metricFormats = {
  200005: ['消耗（元）', 100], 300001: ['商品点击数', 1],
  301004: ['商品成交数', 1], 301006: ['商品ROI', 10000]
};

function formatTrend(request, response) {
  const { deliveryStartTime, deliveryEndTime } = request.req;
  const { baseResp, resp } = response.data;
  const rows = resp?.detailRows?.[0]?.indicatorRows;
  if (baseResp?.errcode !== 0 || !Array.isArray(rows)) throw Error('微信没有返回首页趋势数据');
  const time = epoch => {
    if (!/^\d{10}$/.test(String(epoch))) throw Error('官方时间格式已变化');
    return new Date(Number(epoch) * 1000 + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  };
  const summary = {}, hours = new Map();
  for (const metric of rows) {
    const format = metricFormats[metric.id];
    if (!format) throw Error('首页指标已变化，需核对官网单位');
    const [name, divisor] = format;
    const convert = value => {
      if (!/^-?\d+(\.\d+)?$/.test(String(value))) throw Error('微信返回的指标值有误');
      return Number(value) / divisor;
    };
    summary[name] = convert(metric.value);
    for (const [ts, value] of Object.entries(metric.tsValueMap || {})) {
      if (!hours.has(ts)) hours.set(ts, { time: time(ts) });
      hours.get(ts)[name] = convert(value);
    }
  }
  if (Object.keys(summary).length !== Object.keys(metricFormats).length) throw Error('首页趋势指标不完整');
  return { from: time(deliveryStartTime), to: time(deliveryEndTime), summary,
    hours: [...hours.values()].sort((a, b) => a.time.localeCompare(b.time)) };
}

async function trends(page) {
  const initial = Date.now();
  const day = ms => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(ms);
  const dates = [day(initial - 86400000), day(initial)];
  const watch = date => page.waitForResponse(r => {
    const url = new URL(r.url());
    if (url.origin !== new URL(home).origin || !url.pathname.endsWith('/queryIndicator')) return false;
    const seconds = Number(r.request().postDataJSON()?.req?.deliveryStartTime);
    return Number.isFinite(seconds) && day(seconds * 1000) === date;
  }, { timeout: 24000 });
  const periods = await Promise.all(dates.map(async date => {
    const r = await watch(date);
    return formatTrend(r.request().postDataJSON(), await r.json());
  }));
  const snapshot = await dashboard(page);
  return { account: snapshot.account, scope: snapshot.scope, source: home, captured: snapshot.captured, timezone: 'Asia/Shanghai', periods };
}

function csvReport(report) {
  if (!Array.isArray(report.columns) || !Array.isArray(report.rows)) throw Error('CSV 仅适用于带列名的订单与报表');
  const cell = value => {
    let text = String(value ?? '');
    if (/^\s*[=+@-]/.test(text) && !/^-?\d+(?:\.\d+)?%?$/.test(text) && text !== '-') text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const lines = [report.columns.map(cell).join(',')];
  for (const row of report.rows) lines.push(report.columns.map(key => cell(row[key])).join(','));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

async function writeNewFile(file, content) {
  const dir = await fs.mkdtemp(path.join(path.dirname(path.resolve(file)), '.加热导出-'));
  const pending = path.join(dir, 'report');
  try {
    await fs.writeFile(pending, content, { mode: 0o600 });
    await fs.link(pending, file);
  } finally {
    await fs.unlink(pending).catch(() => {});
    await fs.rmdir(dir).catch(() => {});
  }
}

const usage = '用法：node promote.cjs login [--show] | menu | home | trend | view 页面名 | detail 标准短视频订单号 | data \'{...}\' | plan \'{...}\' | submit \'{...}\'，可加 --out 新文件.json（报表还支持 .csv）';
async function main(args) {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === '--help') { console.log(usage); return; }
  if (!['login', 'menu', 'home', 'trend', 'view', 'detail', 'data', 'plan', 'submit'].includes(cmd)) throw Error(usage);
  const outfile = rest.indexOf('--out');
  let file;
  if (outfile !== -1) {
    if (outfile !== rest.length - 2 || !rest[outfile + 1]) throw Error(usage);
    if (cmd === 'submit') throw Error('提交回执直接输出到当前任务');
    file = rest.splice(outfile, 2)[1];
    if (!/\.json$/i.test(file) && !(cmd === 'data' && /\.csv$/i.test(file))) throw Error('输出支持 JSON，数据表另支持 CSV');
    try { await fs.access(file); throw Error('输出文件已存在，请使用新的文件名。'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  const needsSpec = ['data', 'plan', 'submit'].includes(cmd);
  const showLogin = cmd === 'login' && rest.length === 1 && rest[0] === '--show';
  if (showLogin) rest.pop();
  if (rest.length !== Number(needsSpec || cmd === 'view' || cmd === 'detail')) throw Error(usage);
  const spec = needsSpec ? JSON.parse(rest[0]) : {};
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw Error('任务参数须为 JSON 对象');
  if(cmd==='plan'){
    const {accountName,accountId,...plan}=spec;
    require('./plan.cjs').validate(plan);
  }
  const browser = await connect();
  const context = browser.contexts()[0];
  let page, trendResult;
  let keep = false;
  try {
    if (cmd === 'submit') {
      console.log(JSON.stringify(await require('./submit.cjs').submitReview(context, spec), null, 2));
      return;
    }
    if (cmd === 'login') {
      page = embedded.enabled()?await embedded.operator(context):context.pages().find(p => p.url() === home || p.url().startsWith('https://channels.weixin.qq.com/login.html'));
      keep = true;
    }
    if (!page) {
      page = await backgroundPage(context);
      if (cmd === 'trend') {
        trendResult = trends(page);
        trendResult.catch(() => {}); // Login redirects are reported by the shared login check below.
      }
      await page.goto(home, { waitUntil: 'domcontentloaded' });
    }
    if (showLogin && !embedded.enabled()) await page.bringToFront();
    const menu = page.locator('#menuBar');
    try { await menu.waitFor({ state: 'attached', timeout: 12000 }); }
    catch (e) {
      if (new URL(page.url()).pathname.includes('login')) {
        if(embedded.enabled()) throw Error('请在应用内的官网页扫描微信登录码。');
        keep = cmd === 'login' || !context.pages().some(p => p !== page && p.url().startsWith('https://channels.weixin.qq.com/login.html'));
        throw Error('请在专用 Chrome 中扫描微信登录码。可运行 node promote.cjs login --show 主动查看。');
      }
      throw Error('未找到加热平台的账号菜单，请检查专用 Chrome 窗口。');
    }
    if (new URL(page.url()).origin !== new URL(home).origin) throw Error('当前页面不是微信视频号加热平台');
    let result;
    if (cmd === 'login') result = { status: '已登录', account: await require('./desktop/account-id.cjs').readPageAccount(page) };
    if (cmd === 'menu') result = await scopeMenu(page);
    if (cmd === 'home') result = await dashboard(page);
    if (cmd === 'detail') result = await readVideoOrder(page, rest[0]);
    if (cmd === 'view') result = await readView(page, rest[0]);
    if (cmd === 'trend') result = await trendResult;
    if (cmd === 'data') result = await require('./data.cjs').readData(page, spec);
    if (cmd === 'plan') {
      const {accountName,accountId,...plan}=spec;
      const who=await require('./desktop/account-id.cjs').readAccountIdentity(page,{accountInfoOnly:true});
      const account=who.name;
      if ((accountName&&accountName!==account)||(accountId&&accountId!==who.id))throw Error('当前企业或加热账号 ID 与指定账户不一致');
      await page.goto(home,{waitUntil:'domcontentloaded'});
      result = { account,accountId:who.id, ...await require('./plan.cjs').runPlan(page, plan) };
      keep = true;
      if (result.type === '短视频' && result.orderType === '标准订单' && result.fields?.['扣费方式'] === '预先扣费') {
        try { result.review = await require('./submit.cjs').saveReview(page, account, result); }
        catch (e) { result.submissionReviewError = e.message; }
      }
    }
    const json = JSON.stringify(result, null, 2) + '\n';
    if (file) {
      await writeNewFile(file, /\.csv$/i.test(file) ? csvReport(result) : json);
      console.log(path.resolve(file));
      if (cmd === 'data') console.log(JSON.stringify({ total:result.total, rows:result.rows.length, complete:result.complete, notices:result.notices }));
    }
    else process.stdout.write(json);
  } finally {
    if (page && !keep) await page.close().catch(() => {});
    await browser.close();
  }
}
module.exports = { formatTrend, csvReport, browserDriver, connect, backgroundPage, writeNewFile, dashboard, readOrderFields };
if (require.main === module) main(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
