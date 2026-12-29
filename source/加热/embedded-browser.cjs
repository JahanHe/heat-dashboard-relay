'use strict';
const enabled=()=>Boolean(process.env.WX_EMBEDDED_CDP);
function loopback(value,protocols) {
  let url;
  try{url=new URL(value);}catch{throw Error('应用内浏览器连接地址无效');}
  if(!protocols.includes(url.protocol)||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.hash||url.search)
    throw Error('应用内浏览器仅接受本机专用连接');
  return url;
}
async function attach(chromium){
  if(process.env.WX_EMBEDDED_SHARE_BROKER==='1'){
    const shared=await broker('/shared-browser',{});
    const endpoint=loopback(shared.endpoint,['ws:']);
    if(!/^\/[a-f\d-]{16,64}$/i.test(endpoint.pathname))throw Error('本实例的共享浏览器连接无效');
    return chromium.connect(endpoint.href,{timeout:25000}).catch(()=>{
      throw Object.assign(Error('本实例的共享官网连接暂不可用，请重试'),{code:'BROWSER_SHARED_UNAVAILABLE'});
    });
  }
  return attachDirect(chromium);
}
async function attachDirect(chromium,cdp=process.env.WX_EMBEDDED_CDP){
  let url=loopback(cdp,['http:','ws:']);
  if(url.protocol==='http:'){
    if(url.pathname!=='/')throw Error('应用内浏览器端口路径无效');
    const info=await fetch(new URL('/json/version',url),{redirect:'error',signal:AbortSignal.timeout(20000)})
      .catch(e=>{if(e.name==='TimeoutError')throw Object.assign(Error('电脑繁忙，内嵌官网浏览器未在 20 秒内就绪'),{code:'BROWSER_ATTACH_TIMEOUT'});throw e;});
    if(!info.ok)throw Error('应用内浏览器暂未就绪');
    const ws=loopback((await info.json()).webSocketDebuggerUrl,['ws:']);
    if(ws.port!==url.port)throw Error('应用内浏览器返回了其他端口');
    url=ws;
  }
  if(!/^\/devtools\/browser\/[\da-z-]+$/i.test(url.pathname))throw Error('应用内浏览器调试端点无效');
  return chromium.connectOverCDP(url.href,{timeout:25000,noDefaults:true});
}
async function share(chromium,workspaceDir,cdp,operatorId){
  // A fresh CDP attachment creates another isolated script world in every live renderer.
  const owner=await attachDirect(chromium,cdp);
  try{
    await operator(owner.contexts()[0],operatorId);
    const {endpoint}=await owner.bind('视频号加热工作台',{host:'127.0.0.1',port:0,workspaceDir});
    return {endpoint,isLive:()=>owner.isConnected(),async close(){
      if(owner.isConnected())try{await owner.unbind();}finally{await owner.close();}
    }};
  }catch(error){await owner.close();throw error;}
}
async function broker(route,body) {
  const endpoint=loopback(process.env.WX_EMBEDDED_BRIDGE,['http:']), token=process.env.WX_EMBEDDED_TOKEN;
  if(endpoint.pathname!=='/'||!token||token.length<16)throw Error('应用内后台页控制服务未就绪');
  const response=await fetch(new URL(route,endpoint),{method:'POST',redirect:'error',signal:AbortSignal.timeout(route==='/close-worker'?15000:45000),
    headers:{'authorization':'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)})
    .catch(e=>{
      if(e.name!=='TimeoutError')throw e;
      if(route==='/shared-browser')throw Object.assign(Error('等待本实例共享官网连接超过 45 秒'),{code:'BROWSER_SHARED_TIMEOUT'});
      throw Object.assign(Error(route==='/worker'?'电脑繁忙，创建后台官网页面等待超过 45 秒':'后台官网页面尚未关闭'),{code:'BROWSER_WORKER_TIMEOUT'});
    });
  if(!response.ok){
    const failure=await response.json().catch(()=>null);
    if(/^BROWSER_(?:WORKER|SHARED)_[A-Z_]+$/.test(failure?.code)&&typeof failure.error==='string')throw Object.assign(Error(failure.error),{code:failure.code});
    throw Error('应用内后台页操作失败（'+response.status+'）');
  }
  const result=await response.json();
  if(result.ok!==true)throw Error('应用内后台页未确认操作');
  return result;
}
async function targetId(page) {
  const session=await page.context().newCDPSession(page);
  try{return (await session.send('Target.getTargetInfo')).targetInfo.targetId;}
  finally{await session.detach().catch(()=>{});}
}
async function operator(context,id=process.env.WX_EMBEDDED_TARGET_ID) {
  if(!/^[a-z\d-]{8,128}$/i.test(id||''))throw Error('应用官网视图未注册');
  for(const page of context.pages()){
    if(await targetId(page).catch(()=>null)===id) return page;
  }
  throw Error('应用内官网视图已关闭，请重新打开桌面端');
}
async function worker(context,marker) {
  const release=()=>broker('/close-worker',{marker});
  try {
    // A collection page dies with its sampler. Renewal forms and cashier pages can outlive their creator.
    const sampler=process.env.WX_DESKTOP_INTERVAL==='1'&&process.env.WX_REPORT_ROOT&&process.env.WX_REPORT_READ_UNTIL;
    const result=await broker('/worker',sampler?{marker,pid:process.pid}:{marker});
    // Electron can attach an initially blank target before its marker navigation reaches Playwright.
    const until=Date.now()+20000;
    let page;
    do {
      page=context.pages().find(p=>p.url()===marker);
      if(!page) await new Promise(resolve=>setTimeout(resolve,60));
    } while(!page && Date.now()<until);
    if(!page)throw Error('应用内后台页尚未就绪');
    const id=await targetId(page);
    if(id===process.env.WX_EMBEDDED_TARGET_ID||(result.targetId&&result.targetId!==id))
      throw Error('应用内后台页标识不匹配');
    // Native Electron views are owned and destroyed by the main process. A CDP page close can target a window.
    let closing;
    page.close=()=>closing ||= release().catch(error=>{closing=null;throw error;});
    // Unmounted WebContentsViews can have an empty layout viewport even when their target is active.
    await page.setViewportSize({width:1440,height:1000});
    return page;
  } catch(error){await release().catch(()=>{});throw error;}
}
module.exports={enabled,attach,share,targetId,operator,worker};
