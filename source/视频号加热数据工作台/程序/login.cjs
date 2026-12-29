'use strict';
const {attach}=require('./browser.cjs');
// 只观察专用窗口里的官网登录切换。检测到登录后，另开后台页核验完整身份。
async function watch(service){
 let browser,debounce;
 const reconnect=()=>setTimeout(()=>watch(service),10000).unref();
 try{browser=await attach()}catch{service.offline('专用 Chrome 未连接');return reconnect()}
 const ctx=browser.contexts()[0];
 const official=url=>url.startsWith('https://channels.weixin.qq.com/promote/pages/platform/');
 const login=url=>/^https:\/\/channels\.weixin\.qq\.com\/(login\.html|promote\/pages\/platform\/login)([?#]|$)/.test(url);
 function check(trigger){
  clearTimeout(debounce);
  debounce=setTimeout(()=>{
   if(!browser.isConnected())return;
   if(service.state.busy||service.state.checking)return check(trigger);
   service.check(trigger).catch(()=>{});
  },1100);
 }
 function observe(p){
  if(p.url().startsWith('about:blank#weixin-promote-'))return;
  let url=p.url();
  p.on('framenavigated',frame=>{
   if(frame!==p.mainFrame())return;
   const before=url;
   url=frame.url();
   if(login(url)){
    clearTimeout(debounce);
    service.offline('官网等待扫码');
   }else if(official(url)&&(login(before)||!service.state.current)){
    check(true);
   }
  });
  p.on('response',async r=>{
   if(!official(p.url())||!r.url().startsWith('https://channels.weixin.qq.com/promote/api/web/transfer/MMFinderPromotionDspApisvr/getUserPrepare'))return;
   try{
    const id=(await r.json())?.data?.accountId;
    if(typeof id==='string'&&id!==service.state.current?.id)check(true);
   }catch{}
  });
 }
 ctx.on('page',observe);
 ctx.pages().forEach(observe);
 browser.once('disconnected',()=>{
  clearTimeout(debounce);service.offline('专用 Chrome 已关闭');reconnect();
 });
 if(ctx.pages().some(p=>official(p.url())))check(false);
 else service.offline('等待登录加热官网');
}
module.exports=watch;
