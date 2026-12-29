const fs=require('node:fs'),assert=require('node:assert/strict');
module.exports=async function details(list,p,r,cached,partial,{timeout=165000,attempts=3,delay=380,progress=()=>{},includeCancelled=false}={}){
 const now=Date.now(),all=[],ids=[];
 const byId=new Map(cached.map(x=>[x.id,x]));
 for(const o of list.orders.slice().sort((a,b)=>Number(a.status==='加热中')-Number(b.status==='加热中'))){
  if(!includeCancelled&&o.status.includes('取消')&&!(o.spend>0))continue;
  const x=byId.get(o.id),at=Date.parse(x?.captured);
  // ponytail: 同一份列表重试时，最多复用一分钟内的在投明细，保留原采集时间。新列表须重查。
  const recent=x&&o.status==='加热中'&&at>=Date.parse(list.asOf)&&at<=now&&now-at<60000&&Number.isFinite(x.spend)&&x.spend>=o.spend;
  if(x&&x.status===o.status&&x.spendStart===o.spendStart&&x.spendEnd===o.spendEnd&&
     (o.spendEnd!=='-'?x.spend===o.spend:recent))all.push(x);
  else ids.push([o.id,o.status,o.spendStart,o.spendEnd,o.spend]);
 }
 console.log('待核对',ids.length);
 assert(ids.length+all.length>0);
 if(!ids.length)return all;
 const date=t=>new Date(t*1000+28800000).toISOString().slice(0,19).replace('T',' ');
 const endpoint='/getFeedPromotionOrderDetail';

 const {measures,product}=require(r+'order-videos.cjs');
 assert(ids.every(([id])=>/^\d{10}_\d+$/.test(id)));
 const open=()=>Promise.all([p.waitForResponse(x=>new URL(x.url()).pathname.endsWith(endpoint),{timeout}),p.goto('https://channels.weixin.qq.com/promote/pages/platform/short-video/detail?promotionId='+ids[0][0]+'&from=OrderList',{waitUntil:'domcontentloaded',timeout})]);
 const [response]=await open().catch(async e=>{
  if(e.name!=='TimeoutError'||attempts<2)throw e;
  console.warn('详情页超时，重新加载');
  await p.goto('about:blank',{timeout:10000});
  return open();
 });
 if(!response.ok())throw Error('详情请求状态 '+response.status());
 const req=response.request(), u=new URL(req.url()),body=req.postDataJSON();
 assert.equal(u.origin,'https://channels.weixin.qq.com');
 assert.equal(u.pathname,'/promote/api/web/transfer/MmFinderPromotionApiSvr/getFeedPromotionOrderDetail');
 assert.equal(body.promotionId,ids[0][0]);
 const headers=Object.fromEntries(Object.entries(req.headers()).filter(([k])=>['content-type','finger-print-device-id','promote-biz-id','uab-session-id'].includes(k)));
 const orders=all.slice();
 let cursor=0;
 async function worker(){
 while(cursor<ids.length){
  const [id,status,spendStart,spendEnd,spend]=ids[cursor++];
  assert(/^\d{10}_\d+$/.test(id));
  progress(orders.length+1,all.length+ids.length);
  let reply;
  if(body.promotionId===id)reply=await response.json();
  else{
   await new Promise(resolve=>setTimeout(resolve,delay));
   reply=await p.evaluate(async({url,headers,body,attempts})=>{
    let resp;for(let attempt=0;attempt<attempts;attempt++){try{resp=await fetch(url,{headers,method:'POST',body:JSON.stringify(body),mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(25000)});break}catch(e){if(attempt+1===attempts)throw e;await new Promise(resolve=>setTimeout(resolve,1200))}}
    if(!resp.ok)throw Error('详情请求状态 '+resp.status);
    return resp.json();
   },{url:u.href,headers,body:{...body,promotionId:id},attempts});
  }
  const raw=reply?.data?.order;
  if(!raw){
   const codes=[reply,reply?.baseResp,reply?.data,reply?.data?.baseResp,reply?.data?.resp?.baseResp]
    .flatMap(x=>[x?.errCode,x?.errcode,x?.err_code,x?.ret,x?.code]).filter(v=>/^-?\d{1,10}$/.test(String(v)));
   const reason=[reply,reply?.baseResp,reply?.data,reply?.data?.baseResp,reply?.data?.resp?.baseResp]
    .flatMap(x=>[x?.errMsg,x?.errmsg,x?.err_msg,x?.message,x?.msg]).join(' ');
   const hint=reason.match(/未登录|登录失效|登录过期|重新登录|其他设备|异地登录|频繁|频率限制|限流|无权限|权限不足|系统繁忙/)?.[0];
   throw Error(new Date().toISOString()+' 订单详情缺失，平台返回码 '+(codes.join('/')||'未提供')+(hint?'，平台提示含「'+hint+'」':''));
  }
  const info=raw.orderInfo;
  assert.equal(info.promotionId,id);
  const rows=raw.feedMaterialList.map(({finderObject:f,indicator:x})=>{
   const {plays,spendYuan}=measures(x);
   return {...product(f),videoId:f.globalExportId||f.exportId,title:f.description||'',createTime:f.createTime,author:f.accountInfo?.nickName||'',plays,spendYuan,res:x.feedReserveliveUv,metrics:measures(x)}
  });
  const {plays,spendYuan}=measures(raw.indicator),res=raw.indicator.feedReserveliveUv;
  if(partial)console.log(id,status,info.duration,spend,spendYuan,plays,res);
  orders.push({id,target:info.promotionTarget,author:info.targetUserInfo?.nickName,captured:new Date().toISOString(),status,spendStart,spendEnd,spend:spendYuan,start:date(info.actualStartts),end:info.actualEndts?date(info.actualEndts):null,limit:info.duration,name:info.orderName,plays,res,rows,metrics:measures(raw.indicator)});
  if(partial)fs.writeFileSync(partial,JSON.stringify(orders),{mode:0o600});
 }
 }
 await Promise.all([worker(),worker()]);
 progress(orders.length,orders.length);
 return orders;
}
