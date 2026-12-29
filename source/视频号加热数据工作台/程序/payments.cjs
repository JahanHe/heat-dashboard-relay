'use strict';
const assert=require('node:assert/strict');
const {attach,backgroundPage}=require('./browser.cjs');
const {readAccountIdentity}=require('./account.cjs');
const {readData}=require('./mon21-data.cjs');
const {verify}=require('./collect.cjs');
const orders=require('../../加热/desktop/orders.cjs');
function payments(store){
 const {sql}=store;
 const rows=(k,t)=>sql('SELECT * FROM checkout WHERE k=? ORDER BY checked DESC,name').all(k).filter(r=>t==null||r.t===t);
 const account=k=>sql('SELECT wx AS id,name,channel FROM accounts WHERE k=?').get(k);
 const task=(k,t)=>store.tasks().find(x=>x.k===k&&x.t===t&&x.productId);
 const pending=r=>!r.paidAt&&r.status==='待支付';
 function reserve(r){
  assert(task(r.k,r.t)?.productId.split(',').includes(r.product)&&r.vid&&r.author&&r.name.length<=20&&r.name.length>0&&Number.isSafeInteger(r.budget)&&r.budget>0);
  const at=Date.now();
  sql("INSERT INTO checkout(k,t,batch,name,budget,product,vid,author,goal,bid,target,status,checked,reserved) VALUES(?,?,?,?,?,?,?,?,?,?,?,'提交待核',?,?)")
  .run(r.k,r.t,r.batch,r.name,r.budget,r.product,r.vid,r.author,r.goal,r.bid,r.target,at,at);
 }
 function receipt(r,id,due,discount,quick,status='待支付'){
  assert(/^\d{10}_\d+$/.test(id)&&[due,discount].every(v=>Number.isSafeInteger(v)&&v>=0)&&due+discount===r.budget);
  assert.equal(sql("UPDATE checkout SET id=?,due=?,discount=?,quick=?,status=?,checked=? WHERE k=? AND batch=? AND name=? AND id IS NULL AND budget=? AND vid=? AND t=?")
   .run(id,due,discount,+!!quick,status,Date.now(),r.k,r.batch,r.name,r.budget,r.vid,r.t).changes,1);
 }
 function update(k,t,statuses,at=Date.now()){
  const known=new Set(rows(k,t).map(r=>r.id).filter(Boolean));
  store.transaction(()=>{
   for(const {orderId,status} of statuses)if(known.has(orderId))store.syncOrder(k,orderId,status,at);
   codes(k);
  });
 }
 // 仅接收从已核实账户读取的指定批次流水，合付必须完整命中且金额相符。
 function reconcile(k,t,batch,records,statuses,at){
  const batches=new Set([batch].flat());
  const list=rows(k,t).filter(r=>batches.has(r.batch));
  const verified=new Map();
  for(const rec of records.filter(r=>r.status==='支付成功')){
   assert(rec.kind==='预先扣费'&&rec.at&&rec.amount<0&&rec.ids.length);
   let total=0;
   for(const id of rec.ids){
    const r=list.find(r=>r.id===id);
    assert(r&&id&&!verified.has(id)&&r.due>0,'交易编号或批次不匹配');
    verified.set(id,{paidAt:rec.at,returned:0,returnedAt:null});total+=r.due;
   }
   assert.equal(total,-rec.amount,'交易金额与订单不符');
  }
  assert(list.length&&verified.size===list.length&&statuses.length===list.length);
  for(const rec of records.filter(r=>r.status==='退还成功')){
   const v=verified.get(rec.ids[0]);
   assert(rec.ids.length===1&&v&&rec.at&&rec.amount>0&&!v.returned&&rec.amount<=list.find(r=>r.id===rec.ids[0]).due);
   v.returned=rec.amount;v.returnedAt=rec.at;
  }
  store.transaction(()=>{
   for(const [id,v] of verified){
    const state=statuses.find(o=>o.orderId===id)?.status;
    assert(state&&state!=='-'&&Number.isSafeInteger(at));
    const r=list.find(o=>o.id===id);
    assert(!r.paidAt||r.paidAt===v.paidAt);
    sql("UPDATE checkout SET paidAt=?,returned=?,returnedAt=?,status=CASE WHEN status='待支付' THEN '已支付 · 官网待同步' ELSE status END WHERE k=? AND t=? AND id=?").run(v.paidAt,v.returned,v.returnedAt,k,r.t,id);
    store.syncOrder(k,id,state,at);
   }
   codes(k);
  });
 }
 function codes(k){
  sql('DELETE FROM cashier WHERE expires<=?').run(Date.now());
  const ids=new Set(rows(k).filter(pending).map(r=>r.id));
  return sql('SELECT * FROM cashier WHERE k=?').all(k).flatMap(r=>{
   if(JSON.parse(r.ids).every(id=>ids.has(id)))return [JSON.parse(r.code)];
   sql('DELETE FROM cashier WHERE k=? AND t=? AND ids=?').run(k,r.t,r.ids);return [];
  });
 }
 async function connected(k,fn){
  const who=account(k),b=await attach(true);let p;
  try{
   const context=b.contexts()[0];p=await backgroundPage(context);
   const check=async()=>verify(who,await readAccountIdentity(p,{accountInfoOnly:true}));
   await check();return await fn(p,context,check);
  }finally{await p?.close().catch(()=>{});await b.close()}
 }
 async function refresh(k){
  const ids=rows(k).filter(r=>pending(r)||r.status==='已支付 · 官网待同步'||r.status==='审核中').map(r=>r.id);
  if(!ids.length)return;
  await connected(k,async(p,ctx,check)=>{
   const r=await readData(p,{report:'orders',id:ids.join(',')});
   const statuses=r.rows.map(o=>({orderId:o.订单信息.trim().split(/\s+/).at(-1),status:o.订单状态}));
   assert(r.complete&&statuses.length===ids.length&&ids.every(id=>statuses.some(o=>o.orderId===id&&o.status)),'官网未完整返回本组状态');
   await check();update(k,null,statuses,Date.parse(r.capturedAt));
  });
 }
 // 任务只记录归属。一个账号的免验证首单未确认时，其他商品也不能取码。
 function queue(k){
  const active=codes(k),live=new Set(active.flatMap(c=>c.orderIds));
  const list=rows(k).filter(r=>pending(r)&&r.id&&r.due>0).sort((a,b)=>a.reserved-b.reserved||a.id.localeCompare(b.id));
  const quick=list.filter(r=>r.quick&&!r.discount);
  const first=active.find(c=>c.needsQuickPayConsent)||active.find(c=>quick.some(r=>c.orderIds.includes(r.id)));
  if(first)return {priority:true,codes:[first],groups:[]};
  if(quick.length){
   const next=quick.find(r=>r.claimed)||quick[0];
   return {priority:true,codes:[],groups:next.claimed?[]:[[next]]};
  }
  const free=list.filter(r=>!live.has(r.id)&&!r.claimed);
  const groups=free.filter(r=>r.discount).map(r=>[r]);
  const cash=free.filter(r=>!r.discount);
  // 有效合付码不能追加订单，等原码付款或过期后再合并剩余现金单。
  if(cash.length&&!list.some(r=>!r.discount&&live.has(r.id)))groups.push(cash);
  return {priority:false,codes:active,groups};
 }
 const groups=k=>queue(k).groups;
 const match=(k,ids)=>groups(k).find(g=>g.length===ids.length&&g.every(r=>ids.includes(r.id)));
 async function settle(k,t,ids,grant){
  const a=account(k);
  assert(ids.length&&new Set(ids).size===ids.length);
  const selected=match(k,ids);
  assert(a?.id&&selected&&selected.every(r=>(t==null||t===r.t)&&task(k,r.t)?.productId.split(',').includes(r.product)&&r.due+r.discount===r.budget),'支付分组已变化，请重新核对');
  const drafts=selected.map(r=>({account:a.name,accountId:a.id,orderId:r.id,budget:r.budget/100,review:{
   account:a.name,name:r.name,budget:r.budget/100,preparedAt:new Date(r.reserved??Number(r.id.split('_')[0])*1000).toISOString(),
   videos:JSON.parse(r.vid).map(videoId=>({videoId})),discount:r.discount/100,cashDue:r.due/100}}));
  const options={liveCodes:codes(k)};
  if(grant){
   assert(selected.length===1&&selected[0].quick&&!selected[0].discount);
   options.authorize=async footer=>store.transaction(()=>{
    const r=selected[0];
    assert(match(k,ids),'免验证订单已变化，请重新核对');
    assert.deepEqual(footer.orderIds,[r.id]);assert.equal(Math.round(footer.amount*100),r.due);
    grant(r);
    assert.equal(sql("UPDATE checkout SET claimed=? WHERE k=? AND t=? AND id=? AND status='待支付' AND claimed IS NULL AND paidAt IS NULL").run(Date.now(),k,r.t,r.id).changes,1);
   });
  }
  const browser=await attach(true);
  let result;
  try{
   result=await orders.settlement(drafts,{...options,context:browser.contexts()[0]});
  }finally{
   if(result?.codes?.length)setTimeout(()=>browser.close().catch(()=>{}),130000).unref();
   else await browser.close();
  }
  update(k,null,result.statuses||[]);
  for(const c of result.codes||[]){
   assert(c.orderIds.every(id=>ids.includes(id))&&c.orderIds.length>0);
   assert.equal(Math.round(c.amount*100),selected.filter(r=>c.orderIds.includes(r.id)).reduce((n,r)=>n+r.due,0));
   sql('INSERT OR REPLACE INTO cashier VALUES(?,?,?,?,?)').run(k,0,JSON.stringify(c.orderIds),c.expiresAt,JSON.stringify(c));
  }
  return {kind:result.kind,message:result.message,statuses:result.statuses};
 }
 let busy=false;
 async function request({k,t,action,ids}){
  if(action==='counts')return sql("SELECT k,count(*) AS n FROM checkout WHERE status='待支付' AND paidAt IS NULL GROUP BY k").all();
  assert(t==null,'支付已移至账户旁，请刷新工作台');
  k=Number(k);assert(Number.isSafeInteger(k)&&account(k),'未找到加热账户');
  let message='';
  if(action==='refresh'||action==='qr'){
   if(busy)throw Error('正在核对订单，请稍后');busy=true;
   try{
    if(action==='refresh')await refresh(k);
    else{
     const r=await settle(k,null,String(ids).split(','));
     message=r.kind==='authorization'?'官网仅提供免验证支付，本次未扣款。':r.message;
    }
   }finally{busy=false}
  }
  const safe=rows(k).map(({vid,batch,...r})=>r);
  const q=queue(k);
  return {rows:safe,codes:q.codes,priority:q.priority,groups:q.groups.map(g=>g.map(r=>r.id)),message};
 }
 return {request,reconcile,reserve,receipt,update,settle,rows,codes,groups,refresh};
}
module.exports=payments;
