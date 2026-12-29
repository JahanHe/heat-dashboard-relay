'use strict';
const permits=new WeakMap(), installed=new WeakMap(),feedback=new WeakMap(),targets=new Map();
const events={request:'本机已按本组新单号放行官网付款请求',frame:'官网收银页已获准打开',scope:'本机已拦截与本组订单不符的付款请求',expired:'本机付款请求许可已过期',reused:'本机已拦截重复付款请求',route:'本机已拦截不在本次授权范围的官网收银页',frameExpired:'本机收银页许可已过期',method:'本机已拦截未获准的免扫码方式'};
function record(page,event){
  const scope=feedback.get(page);
  if(!scope||!Object.hasOwn(events,event)||scope.seen.has(event)||Date.now()>scope.until)return;
  scope.seen.add(event);scope.listener?.(event,events[event]);
}
const origin='https://channels.weixin.qq.com',detail='/promote/pages/platform/short-video/detail';
function stopAutoCheckout(){
  if(window.__heatStopAutoCheckout)return;
  window.__heatStopAutoCheckout=true;
  if(location.origin==='https://channels.weixin.qq.com'||location.href.startsWith('about:blank')){
    // The official SDK assigns iframe.src before appending it. Reject recharge or unexpected express debit before the iframe can load.
    const property=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'src');
    Object.defineProperty(HTMLIFrameElement.prototype,'src',{...property,set(value){
      let url;try{url=new URL(value,location.href);}catch{}
      if(url?.origin==='https://webeans.my-qcloud.com'&&url.pathname==='/sdk/'){
        const [route,params]=url.hash.slice(1).split('?'),given=window.__heatCheckoutGrant;
        const fast=new URLSearchParams(params).getAll('secretPay').some(v=>v!=='0');
        const block=route!=='/consume/qrcode'?'route':!given||Date.now()>given.until?'frameExpired':fast&&given.mode!=='authorization'?'method':null;
        if(block){
          console.debug('__heatCheckoutTrace '+block);
          this.dataset.heatCheckoutBlocked='true';return;
        }
        console.debug('__heatCheckoutTrace frame');
        delete window.__heatCheckoutGrant;
      }
      return property.set.call(this,value);
    }});
  }
  addEventListener('click',event=>{
    if(!event.isTrusted && location.origin==='https://channels.weixin.qq.com' && location.pathname==='/promote/pages/platform/short-video/detail'
      && event.target instanceof Element && event.target.closest('button')){
      event.preventDefault();event.stopImmediatePropagation();
    }
  },true);
}
async function installGuard(page){
  await page.addInitScript(stopAutoCheckout);await page.evaluate(stopAutoCheckout);
  await page.route(/\/(?:payFeedPromotion|createBatchPayFeedPromotionTask)(?:[?#]|$)/i,async route=>{
    const req=route.request(),url=new URL(req.url()),permit=permits.get(page);
    let body;
    try{const payload=req.postDataJSON();body=payload?.req??payload;}catch{}
    const name=url.pathname.split('/').pop(),id=body?.promotionId;
    const ids=name==='payFeedPromotion'&&typeof id==='string'?[id]:name==='createBatchPayFeedPromotionTask'&&Array.isArray(body?.payReqs)?body.payReqs.map(o=>o?.promotionId):[];
    const current=new URL(page.url()),fromSingle=current.pathname===detail&&current.searchParams.get('promotionId')===id;
    if(!permit||url.origin!==origin||req.method()!=='POST'||current.origin!==origin||
      (permit.ids.length===1?!fromSingle||name!=='payFeedPromotion':current.pathname!=='/promote/pages/platform/order-list'||name!=='createBatchPayFeedPromotionTask')||
      Date.now()>permit.until||JSON.stringify([...ids].sort())!==JSON.stringify(permit.ids)){
      record(page,!permit?'reused':Date.now()>permit.until?'expired':'scope');return route.abort();
    }
    record(page,'request');
    permits.delete(page);return route.fallback();
  });
  // Diagnostics must also work when the submitted form was prepared by another browser client.
  // Permissions are enforced above by the route and frame checks; console output never grants one.
  page.on('console',message=>{
    if(message.type()!=='debug')return;
    const match=/^__heatCheckoutTrace (frame|route|frameExpired|method)$/.exec(message.text());
    if(match)record(page,match[1]);
  });
}
async function guardOwner(page){
  const embedded=require('./embedded-browser.cjs');
  if(!embedded.enabled()){await installGuard(page);return page;}
  // Playwright's shared connection gives each client its own wrapper for the same Chromium tab.
  // Install one request interceptor on that tab so an older client cannot consume its successor's request.
  const id=await embedded.targetId(page),existing=targets.get(id);
  if(existing&&!existing.page.isClosed()){await existing.ready;return existing.page;}
  const entry={page,ready:installGuard(page)};
  targets.set(id,entry);
  const forget=()=>{if(targets.get(id)===entry)targets.delete(id);};
  page.once('close',forget);
  try{await entry.ready;return page;}
  catch(error){forget();throw error;}
}
async function install(page){
  const previous=installed.get(page);
  if(previous){
    const owner=await previous;
    if(!owner.isClosed())return owner;
    if(installed.get(page)!==previous)return install(page);
    installed.delete(page);
  }
  if(page.isClosed())throw Error('原付款核验页面已关闭');
  const ready=guardOwner(page).catch(error=>{installed.delete(page);throw error;});
  installed.set(page,ready);return ready;
}
async function allowOnce(page,ids,mode,listener){
  if(!installed.has(page))throw Error('支付核验尚未就绪');
  const owner=await install(page);
  if(!['qr','authorization'].includes(mode))throw Error('缺少明确的支付方式');
  await page.evaluate(mode=>{window.__heatCheckoutGrant={mode,until:Date.now()+120000};},mode);
  feedback.set(owner,{listener,until:Date.now()+150000,seen:new Set()});
  permits.set(owner,{ids:[...ids].sort(),until:Date.now()+15000});
}
module.exports={install,allowOnce};
