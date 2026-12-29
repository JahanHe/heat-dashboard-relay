'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=process.env.HEAT_LEGACY_DATA;
const read=file=>JSON.parse(fs.readFileSync(path.join(dir,file),'utf8'));
const goal='直播预约';
function cents(v){
 const n=Math.round(v*100);
 assert(Number.isSafeInteger(n)&&n>=0&&n/100===v);
 return n;
}
module.exports=function migrate({save,archive}){
 const batches=[],known=new Map(),lists=new Map();
 function add(at,source,orders){
  assert.equal(new Set(orders.map(o=>o.id)).size,orders.length);
  batches.push({at,source,orders});
 }
 // 旧表的订单号与素材作者均来自同一个专用账户；绝不按订单名称猜作者。
 function detail(o){
  const {id,name,status,spendStart,spendEnd,plays:p,res:r,rows,captured}=o;
  const names=new Set([o.author,...rows.map(v=>v.author)].filter(Boolean));
  const [author]=names;
  assert(names.size===1&&['样本作者甲','样本作者乙'].includes(author));
  assert(!known.has(id)||known.get(id).author===author);
  for(const key of ['plays','res'])assert.equal(rows.reduce((s,v)=>s+v[key],0),o[key]);
  const item={id,name,status,author,goal,c:cents(o.spend),p,r,rows,captured,
    day:spendStart.slice(0,10),start:spendStart.slice(11),end:spendEnd==='-'?'':spendEnd,budget:null};
  if(!known.get(id)?.status.startsWith('已结束'))known.set(id,item);
  return item;
 }
 for(const file of fs.readdirSync(path.join(dir,'days')).sort()){
  if(!/^2026-12-(1[6-9]|2[0-7])_\d+\.json$/.test(file))continue;
  const {orders,...meta}=read('days/'+file);
  archive('days/'+file,meta);
  add(Date.parse(meta.asOf),'旧看板日结',orders.map(detail));
 }
 const timing=read('timing-list.json');
 const first=read('timing-extra.json').filter(o=>o.spendStart.startsWith('2026-12-16'));
 add(Date.parse(timing.asOf),'跨日核对',first.map(detail));
 for(let n=18;n<=23;n++){
  const data=read('cross'+n+'.json');
  add(Math.max(...data.map(o=>Date.parse(o.captured))),'跨日核对',data.map(detail));
 }
 // 这三批保留了早期分素材读数，晚间汇总不能倒推出逐单素材。
 for(const file of ['late25fresh.json','costnow25.json','threefocus25.json']){
  const {orders,details}=read(file);
  const at=Math.max(...details.map(o=>Date.parse(o.captured)));
  add(at,'逐单复核',details.map(detail));
  for(const o of orders){
   assert.equal(o.goal,goal);
   lists.set(o.id,{...o,at});
  }
 }
 for(const file of ['timing-list','keep-list','pace-list','sat-list','sun20-list','mon21-orders','am22-orders','real23-orders']){
  for(const o of read(file+'.json').orders)if(o.goal===goal&&!lists.has(o.id))lists.set(o.id,o);
 }
 const half=[];
 for(let n=22;n<=27;n++)half.push(...read('halfhour-data/2026-12-'+n+'.json'));
 const authors=new Map(half.flatMap(s=>s.orders.filter(o=>o.author).map(o=>[o.id,o.author])));
 // 从官方结束清单补回开投前取消及 24 日跨日单。作者找不到证据的仅存档。
 const extra=new Map(['keep-extra','sun20-details','real23-detail'].flatMap(f=>read(f+'.json').map(o=>[o.id,o])));
 const unverified=[];
 for(let n=17;n<=24;n++){
  const list=read('list-'+(n===17?'':'full-')+'2026-12-'+n+'.json');
  const orders=[];
  for(const [id,status,start,end,spend,target] of n===24?list.ids.concat(list.other):list.ids){
   if(target!==goal||!status.startsWith('已结束'))continue;
   if(known.has(id)&&known.get(id).status.startsWith('已结束'))continue;
   assert.equal(spend,0);
   const prev=known.get(id)||(extra.has(id)?detail(extra.get(id)):null);
   const author=prev?.author||authors.get(id);
   if(!author){unverified.push({id,status,start,end,target,spend});continue}
   orders.push({...prev,id,status,name:prev?.name||lists.get(id)?.name||'',author,goal,c:0,p:prev?.p??null,r:prev?.r??null,
    day:start.slice(0,10),start:start.slice(11),end});
  }
  if(orders.length)add(Date.parse(list.asOf),'旧订单终态',orders);
 }
 archive('未核实作者的零消耗订单',unverified);
 const unknown=[];
 const last=half.filter(s=>s.date==='2026-12-25').at(-1);
 const seen=new Set(last.orders.map(o=>o.id)),closed=[],missing=new Map();
 for(const s of half){
  const orders=[];
  for(const v of s.orders){
   const {id,name,status,c,p,r,start,budget}=v;
   const author=v.author||known.get(id)?.author;
   if(!author){assert(!c&&!p&&!r&&unverified.some(o=>o.id===id));unknown.push({at:s.at,...v});continue}
   assert(!known.has(id)||known.get(id).author===author);
   const o={id,name,status,day:s.date,author,goal,c,p,r,start,budget,end:''};
   orders.push(o);
   if(s.date===last.date&&!seen.has(id))missing.set(id,o);
  }
  for(const k of ['c','p','r'])assert.equal(orders.reduce((a,o)=>a+o[k],0),s[k]);
  add(s.at,'旧看板半小时',orders);
 }
 archive('未核实作者的历史快照',unknown);
 for(const [id,o] of missing){
  assert(!o.c&&!o.p&&!o.r);
  const list=lists.get(id);
  if(list.status.includes('取消')&&list.spend===0)closed.push({...o,status:list.status,end:list.spendEnd});
  else {o.platformStatus=o.status;o.status='历史末次缺失 · 待核'}
 }
 if(closed.length)add(lists.get(closed[0].id).at,'旧订单终态',closed);
 const videos=read('halfhour-data/videos-2026-12-25.json');
 assert(!videos.pending.length&&new Set(videos.rows.map(v=>v[0])).size===videos.rows.length);
 for(const k of ['c','p','r'])assert(Math.abs(videos.rows.reduce((s,[,v])=>s+v[k],0)-last[k])<1e-5);
 archive('videos-2026-12-25',videos);
 for(const {at,source,orders} of batches.sort((a,b)=>a.at-b.at)){
  for(const o of orders)if(lists.has(o.id))o.budget??=cents(lists.get(o.id).budget);
  save(at,source,orders);
 }
};
