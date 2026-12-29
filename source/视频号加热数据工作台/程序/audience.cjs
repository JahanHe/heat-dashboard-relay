'use strict';
const {attach,backgroundPage}=require('./browser.cjs');
const {readAccountIdentity}=require('./account.cjs');
const {verify}=require('./collect.cjs');
const provinces=Object.fromEntries('11北京 12天津 13河北 14山西 15内蒙古 21辽宁 22吉林 23黑龙江 31上海 32江苏 33浙江 34安徽 35福建 36江西 37山东 41河南 42湖北 43湖南 44广东 45广西 46海南 50重庆 51四川 52贵州 53云南 54西藏 61陕西 62甘肃 63青海 64宁夏 65新疆 71台湾 81香港 82澳门'.split(' ').map(s=>[s.slice(0,2),s.slice(2)]));
function compact(info){
 function count(rows,key,label){
  const result={};
  for(const x of rows||[]){
   const n=Number(x.total),name=label(x[key]);
   if(!Number.isSafeInteger(n)||n<0)throw Error('画像数量异常');
   if(n)result[name]=(result[name]||0)+n;
  }
  return result;
 }
 return {gender:count(info.genderInfo,'gender',v=>['未知','男','女'][v]||'未知'),
  age:count(info.ageInfo,'age',v=>['未知','18–24岁','25–29岁','30–39岁','40–49岁','50岁以上'][v]||'未知'),
  region:count(info.cityInfo,'cityId',v=>provinces[Math.floor(v/10000)]||'未知或未匹配'),
  tags:[...new Set((info.interestTagInfo||[]).slice(0,10).map(x=>x.tagName?.trim()).filter(Boolean))]};
}
// 画像保留商品与原单的历史关联，不受看板近三个月的日期窗口影响。
function orders(store,t,save=false){
 const index='aud-orders:'+t.k+':'+t.t+':'+t.productId;
 const prev=JSON.parse(store.sql('select value from archive where key=?').get(index)?.value||'{}');
 const ids=new Set(t.productId.split(',')),list=new Map((prev.rows||[]).map(o=>[o.id,o]));
 function include(blob){
  const r=JSON.parse(require('node:zlib').gunzipSync(blob));
  if(r.productId!==t.productId)return;
  for(const o of r.orders||[]){
   if(!/^\d{10}_\d+$/.test(o.id)||!o.materials?.some(v=>ids.has(v.productId)))continue;
   if((list.get(o.id)?.observed||0)>r.at)continue;
   list.set(o.id,{id:o.id,name:o.name,day:o.day,status:o.status,mixed:o.materials.some(v=>!ids.has(v.productId)),spent:o.spent,observed:r.at});
  }
 }
 const prefix='history:'+t.k+':'+t.t+':';
 const archive=store.sql('select max(rowid) as n from archive where key between ? and ?').get(prefix,prefix+'9').n;
 if(archive!==prev.archive){
  for(const row of store.sql('select value from archive where key between ? and ? order by key').all(prefix,prefix+'9'))include(row.value);
 }
 let last=prev.last||0;
 for(const row of store.sql('select b,payload from product_runs join batches using(b) where k=? and t=? and b>? order by b').all(t.k,t.t,last)){
  include(row.payload);last=row.b;
 }
 const rows=[...list.values()].sort((a,b)=>b.day.localeCompare(a.day));
 if(save)store.sql('insert or replace into archive(key,value) values(?,?)').run(index,JSON.stringify({archive,last,rows}));
 return rows;
}
const key=(k,id)=>'audience:'+k+':'+id;
function read(store,t){
 const get=store.sql('SELECT value FROM archive WHERE key=?');
 return orders(store,t).map(o=>({...o,...JSON.parse(get.get(key(t.k,o.id))?.value||'{}')}));
}
async function fill(store,account,items,progress=()=>{}){
 const k=store.sql('select k from accounts where wx=?').get(account.id)?.k;
 if(!k||k!==account.k)throw Error('账号未匹配');
 const get=store.sql('select value from archive where key=?');
 const queue=[...new Map(items.map(o=>[o.id,o])).values()].filter(o=>{
  const prior=JSON.parse(get.get(key(k,o.id))?.value||'{}');
  return /^\d{10}_\d+$/.test(o.id)&&(!prior.at||prior.statusAtRead!==o.status||prior.spendAtRead!==o.spent||
   Date.now()-prior.at>(o.status==='加热中'?30*60000:7*86400000));
 }).sort((a,b)=>Number(!a.status.startsWith('已结束'))-Number(!b.status.startsWith('已结束'))||b.spent-a.spent);
 if(!queue.length)return;
 const browser=await attach(true);
 let page;
 try{
  page=await backgroundPage(browser.contexts()[0]);
  const check=async()=>verify(account,await readAccountIdentity(page,{accountInfoOnly:true}));
  await check();
  const origin='https://channels.weixin.qq.com',path='/promote/api/web/transfer/MmFinderPromotionApiSvr/getFeedPromotionOrderIndicatorDetail';
  let biz,changed=false;
  page.on('request',r=>{
   if(!r.url().startsWith(origin+'/promote/api/'))return;
   const id=r.headers()['promote-biz-id'];
   if(id&&biz&&id!==biz)changed=true;
   if(id)biz=id;
  });
  // 低播放的新单可能尚未显示画像入口，用同户已结束且有消耗的订单打开报表。
  const first=items.filter(o=>o.status.startsWith('已结束')&&o.spent>0&&/^\d{10}_\d+$/.test(o.id)).sort((a,b)=>b.spent-a.spent)[0]?.id||queue[0].id;
  await page.goto(origin+'/promote/pages/platform/short-video/detail?promotionId='+first+'&from=OrderList',{waitUntil:'domcontentloaded',timeout:45000});
  const [res]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname===path,{timeout:35000}),page.getByText('观众画像',{exact:true}).first().click({timeout:30000})]);
  const req=res.request(),body=req.postDataJSON();
  if(!res.ok()||new URL(req.url()).origin!==origin||body.promotionId!==first)throw Error('官网画像请求不匹配');
  const headers=Object.fromEntries(Object.entries(req.headers()).filter(([k])=>['content-type','finger-print-device-id','promote-biz-id','uab-session-id'].includes(k)));
  const saved=[];
  async function worker(){
   while(queue.length&&!changed){
    const o=queue.shift();
    let reply;
    if(o.id===first)reply=await res.json();
    else{
     await page.waitForTimeout(600);
     reply=await page.evaluate(async({url,headers,body})=>{
      const r=await fetch(url,{method:'POST',mode:'same-origin',redirect:'error',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(25000)});
      if(!r.ok)throw Error('画像请求失败 '+r.status);
      return r.json();
     },{url:req.url(),headers,body:{...body,promotionId:o.id}});
    }
    const info=reply?.data?.indicatorDetail;
    if(!info||[reply.errCode,reply.errcode,reply.data?.baseResp?.errcode].some(c=>Number(c)))throw Error('官网暂未提供画像 '+String(reply.errMsg||reply.errmsg||reply.data?.baseResp?.errmsg||'').slice(0,40)+' '+(reply.errCode||reply.data?.baseResp?.errcode||''));
    const value={...compact(info),at:Date.now(),statusAtRead:o.status,spendAtRead:o.spent};
    saved.push([key(k,o.id),JSON.stringify(value)]);
    if(saved.length===1||saved.length%50===0)progress(saved.length,queue.length,Object.keys(info),value.tags.length);
   }
  }
  const results=await Promise.allSettled(Array.from({length:2},()=>worker().catch(e=>{queue.length=0;throw e})));
  await check();
  if(changed)throw Error('采集期间账户发生变化');
  const put=store.sql('INSERT OR REPLACE INTO archive(key,value) VALUES(?,?)');
  store.transaction(()=>{for(const row of saved)put.run(...row)});
  progress(saved.length,0,'已保存');
  const failed=results.find(r=>r.status==='rejected');
  if(failed)throw failed.reason;
 }finally{await page?.close().catch(()=>{});await browser.close().catch(()=>{})}
}
module.exports={fill,orders,read,compact};
if(require.main===module)(async()=>{
 const status=async()=> (await fetch('http://127.0.0.1:17863/state')).json();
 while((await status()).audienceBusy)await new Promise(r=>setTimeout(r,3000));
 const store=require('./db.cjs').open(),{current}=await status();
 if(!current)throw Error('未核实当前账户');
 const list=store.tasks().filter(t=>t.k===current.k&&t.productId).flatMap(t=>read(store,t));
 const seed=list.filter(o=>o.at&&o.tags.length&&o.status.startsWith('已结束')).sort((a,b)=>b.spent-a.spent)[0];
 const missing=[...new Map(list.filter(o=>!o.at).map(o=>[o.id,o])).values()];
 console.log('待补',missing.length);
 for(let i=0;i<missing.length;i+=110){
  const part=missing.slice(i,i+110);
  if(seed)part.push(seed);
  await fill(store,current,part,(n,left,fields)=>console.log(new Date().toLocaleTimeString(),i+n,typeof fields==='string'?fields:'读取'));
 }
})().catch(e=>{console.error(e.message.split('\n')[0].slice(0,110));process.exitCode=1});
