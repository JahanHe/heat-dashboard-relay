'use strict';
const {day}=require('./db.cjs');
const {readData}=require('./mon21-data.cjs');
const assert=require('node:assert/strict');
const ids={c:200005,p:201004,imps:300000,clicks:300001,sales:301004,gmv:301005,netSales:302024,netGmv:302025};
function monday(date=day()){
 const ms=Date.parse(date);
 return day(ms-((new Date(ms).getUTCDay()+6)%7)*86400000);
}
async function daily(page,start,end,progress=()=>{},save=()=>{}){
 let call,lookup;
 function listen(req){
  const u=new URL(req.url());
  if(u.origin!=='https://channels.weixin.qq.com'||!u.pathname.startsWith('/promote/api/')||req.method()!=='POST')return;
  if(u.pathname.endsWith('/getPromotionDataAnalysisFeedOptions')){
   lookup={url:u.href,headers:Object.fromEntries(Object.entries(req.headers()).filter(([key])=>['content-type','finger-print-device-id','promote-biz-id','uab-session-id'].includes(key)))};
   return;
  }
  if(!u.pathname.endsWith('/queryIndicator'))return;
  const body=req.postDataJSON();
  if(body?.req?.cardType!==3)return;
  const headers=Object.fromEntries(Object.entries(req.headers()).filter(([key])=>['content-type','finger-print-device-id','promote-biz-id','uab-session-id'].includes(key)));
  call={url:u.href,headers,body};
 }
 page.on('request',listen);
 try{
  await readData(page,{report:'analysis',board:'短视频标准看板',maxPages:1},{alternateBoard:'短视频看板'});
  if(!lookup)await page.waitForTimeout(1200);
 }finally{page.off('request',listen)}
 if(!call)throw Error('未读取到短视频看板');
 const template=call.body.req;
 template.indicators=Object.values(ids);
 template.dimFilters=[{filterId:20001,operator:1,values:['2']},{filterId:20004,operator:1,values:['0']}];
 async function query(date,through,video){
  const q={...template};
  const seen=new Set(),rows=[],weekly=date!==through;
  q.dimensions=[...(weekly?[]:[10003]),20001,20003,...(video?[20007,20009]:[])];
  q.deliveryStartTime=Date.parse(date)/1000-28800;
  q.deliveryEndTime=Date.parse(through)/1000-28800+86399;
  let total;
  for(let i=1;i<=1000;i++){
   progress(date+(weekly?' 至 '+through:'')+(video?' · 视频明细':' · 计划汇总')+'第 '+i+' 页');
   q.selectContext={mode:2,pageNum:i,pageSize:100};
   const result=await page.evaluate(async({url,headers,body})=>{
    const r=await fetch(url,{headers,method:'POST',body:JSON.stringify(body),mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(45000)});
    const j=await r.json();return {ok:r.ok,code:j.data?.baseResp?.errcode||j.errCode||j.errcode,resp:j.data?.resp};
   },{...call,body:{...call.body,req:q}});
   if(!result.ok||result.code||!result.resp)throw Error('官网未返回按日素材报表 '+(result.code||''));
   const {detailRows=[],selectContext:c}=result.resp;
   if(i===1)total=Number(c?.totalCount);
   assert(Number.isSafeInteger(total)&&total>=0&&Number(c.totalCount)===total&&c.pageNum===i&&c.pageSize===100,'报表页数变化，未写入');
   for(const r of detailRows){
    const d=Object.fromEntries(r.dimRows.map(x=>[x.id,x.textValue]));
    const v={date,id:d[20003],...(video?{videoId:d[20007]}:{})};
    const key=v.id+'/'+v.videoId;
    assert((weekly||Number(d[10003])===q.deliveryStartTime)&&d[20001]==='2'&&v.id&&(!video||v.videoId)&&!seen.has(key),'报表日期或素材不一致');
    seen.add(key);
    for(const [k,code] of Object.entries(ids)){
     const cell=r.indicatorRows.find(x=>x.id===code);
     assert(cell?.unitType===(['c','gmv','netGmv'].includes(k)?2:3)&&/^-?\d+$/.test(cell.value)&&Number.isSafeInteger(+cell.value),'看板指标缺失 '+k);
     v[k]=Number(cell.value)
    }
    rows.push(v)
   }
   if(rows.length===total)break;
   assert(detailRows.length&&rows.length<total);
   await page.waitForTimeout(200);
  }
  assert.equal(rows.length,total);
  return rows;
 }
 const all=[],costs=[],weeks=[];
 for(let ms=Date.parse(start);ms<=Date.parse(end);ms+=86400000){
  const date=day(ms),[rows,plans]=await Promise.all([query(date,date,true),query(date,date,false)]);
  costs.push(...plans);
  await save(date,rows);
  all.push(...rows);
  if(date===end||new Date(date).getUTCDay()===0){
   const from=monday(date);
   if(from>=start&&from<date){
    const [rows,costs]=await Promise.all([query(from,date,true),query(from,date,false)]);
    weeks.push({start:from,end:date,rows,costs});
   }
  }
 }
 const names=[];
 const videos=[...new Set([...all,...weeks.flatMap(w=>w.rows)].map(x=>x.videoId))];
 // 只展示订单和日期的账户不会自动查标题，沿用同一看板的官方素材查询。
 if(videos.length&&!lookup)lookup={url:call.url.replace('/queryIndicator','/getPromotionDataAnalysisFeedOptions'),headers:call.headers};
 for(let i=0;i<videos.length;i+=50){
  const part=videos.slice(i,i+50);
  const chunk=await page.evaluate(async({url,headers,part})=>{
   const r=await fetch(url,{headers,method:'POST',body:JSON.stringify({req:{materialExportIds:part}}),mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(35000)});
   const j=await r.json();
   if(!r.ok||j.data?.baseResp?.errcode)throw Error('视频名称核对失败');
   return (j.data?.resp?.objectOptions||[]).map(({id,description,createTs})=>({id,description,createTs}));
  },{...lookup,part});
  names.push(...chunk.filter(x=>part.includes(x.id)));
 }
 return {all,names,costs,weeks};
}
function period(end=day()){
 const first=monday(end);
 return {start:day(Date.parse(first)-7*86400000),monday:first,end};
}
function build(task,orders,{all,names,costs=[],weeks=[]},at,window){
 const lookup=new Map(names.map(x=>[x.id,x]));
 // 同一本书可有多个商品链接。任务保留完整 ID 列表，视频仍保留单个原始 ID。
 const idsWanted=new Set(task.productId.split(','));
 const match=orders.filter(o=>(o.name.includes(task.keyword)||o.rows?.some(r=>idsWanted.has(r.productId)))&&(!task.goal||task.goal===o.goal)&&(!task.author||o.author===task.author));
 const byId=new Map(match.map(o=>[o.id,o]));
 function resolve(source){
 const rows=[],seen=new Set();
 for(const v of source){
  const o=byId.get(v.id);
  if(!o)continue;
  const meta=lookup.get(v.videoId);
  // 两张官网报表的视频 ID 命名空间不同。只用单内唯一的完整标题和发布时间匹配。
  const exact=(o.rows||[]).filter(r=>r.videoId===v.videoId);
  const candidates=exact.length?exact:(o.rows||[]).filter(r=>meta?.description?.trim()&&r.title.trim()===meta.description.trim()&&Number(r.createTime)>0&&Number(r.createTime)===Number(meta.createTs));
  const r=candidates.length===1?candidates[0]:null;
  const videoId=r?.videoId||v.videoId;
  const key=[v.id,v.date,videoId].join('/');
  assert(!seen.has(key)&&v.date>=window.start&&v.date<=window.end,'重复视频或日期不符');
  seen.add(key);
  rows.push({...v,sourceVideoId:v.videoId,videoId,title:r?.title||meta?.description||'视频信息缺失',author:r?.author||'',productId:r?.productId||'',productName:r?.productName||''});
 }
 return rows;
 }
 const rows=resolve(all);
 const observed=new Set(rows.map(r=>r.id));
 const plans=match.filter(o=>observed.has(o.id)||o.day>=window.start||o.status==='加热中'||o.fields['结束消耗时间']>=window.start);
 if(plans.some(o=>o.day>=window.start&&o.c>0&&!observed.has(o.id)))throw Error('部分消耗订单未返回逐日素材，请稍后重试');
 const summary=plans.map(o=>({id:o.id,name:o.name,day:o.day,goal:o.goal,status:o.status,budget:o.budget,bid:o.fields['出价(ROI)']||'',spent:o.c,
  materials:(o.rows||[]).map(({videoId,title,author,productId,productName})=>({videoId,title,author,productId,productName}))}));
 const ids=new Set(plans.map(o=>o.id));
 function totals(source,list){
  const wanted=source.filter(x=>ids.has(x.id));
  if(!source.length&&!costs.length)return wanted;
  const key=x=>x.date+'/'+x.id;
  const found=new Set(wanted.map(key)),materials=new Set(list.map(key));
  assert(wanted.length===found.size&&list.every(x=>found.has(key(x)))&&wanted.every(x=>!x.c||materials.has(key(x))),'计划和素材报表未对齐，本轮未写入');
  return wanted;
 }
 const periods=weeks.map(w=>{
  const rows=resolve(w.rows);
  return {start:w.start,end:w.end,rows,costs:totals(w.costs,rows)};
 });
 return {...window,at,productId:task.productId,productName:task.productName,orders:summary,rows,costs:totals(costs,rows),weeks:periods};
}
module.exports={daily,monday,period,build};
