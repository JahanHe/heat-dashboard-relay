'use strict';
const {day}=require('./db.cjs');
const {attach,backgroundPage}=require('./browser.cjs');
const {readAccountIdentity}=require('./account.cjs');
const {itemFrom}=require('./orders-report.cjs');
const {readData}=require('./mon21-data.cjs');
const readDetails=require('./mon21-details.cjs');
const readWindow=require('./read-window.cjs');

function fen(n){
 if(!Number.isFinite(n)||n<0||Math.round(n*100)/100!==n)throw Error('消耗或预算格式异常');
 return Math.round(n*100);
}
function number(x){
 const n=String(x??'').replaceAll(',','').trim();
 return /^\d+$/.test(n)&&Number.isSafeInteger(+n)?+n:null;
}
function parseList(report,start,end){
 if(!report.complete||report.notices.length||report.date.start!==start||report.date.end!==end||report.rows.length!==report.platformTotal)throw Error('官网订单列表不完整，未入库');
 const orders=report.rows.map(fields=>{
  const {id,name,type,status,spentYuan,budgetYuan}=itemFrom(report,fields);
  const spendStart=fields['开始消耗时间']||'-',spendEnd=fields['结束消耗时间']||'-';
  const date=[spendStart,fields['订单创建时间']].find(v=>/^\d{4}-\d\d-\d\d/.test(v))?.slice(0,10);
  if(!/^\d{10}_\d+$/.test(id))throw Error('订单编号格式异常');
  return {id,name,type,status,day:date||day(Number(id.split('_')[0])*1000),start:spendStart.slice(11),end:spendEnd.slice(11),
   goal:fields['优先提升目标']||'',c:fen(spentYuan),budget:budgetYuan==null?null:fen(budgetYuan),p:number(fields['播放数']),r:number(fields['直播预约人数']),fields};
 });
 if(new Set(orders.map(o=>o.id)).size!==orders.length)throw Error('本轮出现重复编号，未入库');
 return orders;
}
function merge(orders,details){
 const byId=new Map(orders.map(o=>[o.id,o]));
 for(const x of details){
  const o=byId.get(x.id);
  if(!o||o.rows||!Array.isArray(x.rows))throw Error('列表和订单详情不符，未入库');
  const authors=new Set([x.author,...x.rows.map(v=>v.author)].filter(Boolean));
  o.author=authors.size===1?[...authors][0]:authors.size?'多个视频号':'';
  if(x.spend!=null){
   if(o.status.startsWith('已结束')&&fen(x.spend)!==o.c)throw Error('已结束订单的列表与详情金额不一致，待复核');
   o.c=fen(x.spend);
  }
  o.p=number(x.plays)??o.p;o.r=number(x.res)??o.r;
  o.rows=x.rows;o.metrics=x.metrics;o.captured=x.captured;
  if(!o.start&&/^\d{4}-\d\d-\d\d /.test(x.start)&&x.start>'2000'){
   o.start=x.start.slice(11);o.day=x.start.slice(0,10);
  }
 }
 return orders;
}
function verify(a,b){
 if(!a?.id||!a.name||a.id!==b?.id||a.name!==b.name||a.channel!==b.channel)throw Error('账号已切换，本轮未入库');
}
async function collect({start,end,signal,progress,automatic,settled,expected,products=[],needsDetail=()=>true,identityOnly=false}){
 readWindow.cancelOn(signal);
 let browser,page,analysis;
 try{
  progress('连接专用 Chrome');
  try{browser=await attach(true)}catch{throw Error('专用 Chrome 未连接，请重新打开专用窗口')}
  page=await backgroundPage(browser.contexts()[0]);
  page.setDefaultTimeout(95000);
  const identify=()=>readAccountIdentity(page,{accountInfoOnly:true});
  progress('核验加热账户');
  const account=await identify();
  if(identityOnly)return account;
  if(expected)verify(expected,account);
  const goods=require('./goods.cjs');
  const window=products.length?goods.period(end):null;
  if(window){
   start=[start,day(Date.parse(window.start)-3*86400000)].sort()[0];
  }
  const label=account.name+' · '+account.id.slice(-5);
  let changed=false,biz;
  const observe=req=>{
   if(!req.url().startsWith('https://channels.weixin.qq.com/promote/api/'))return;
   const value=req.headers()['promote-biz-id'];
   if(value&&biz&&value!==biz)changed=true;
   if(value)biz=value;
  };
  page.on('request',observe);
  let phase='读取订单列表',reportPhase='';
  function update(){progress(label+' · '+phase+(reportPhase?'　|　'+reportPhase:''))}
  const ordersProgress=text=>{phase=text;update()};
  async function readProducts(){
   if(!window)return;
   analysis=await backgroundPage(browser.contexts()[0]);
   analysis.on('request',observe);
   verify(account,await readAccountIdentity(analysis,{accountInfoOnly:true}));
   const report=await goods.daily(analysis,window.start,window.end,text=>{reportPhase=text;update()});
   verify(account,await readAccountIdentity(analysis,{accountInfoOnly:true}));
   reportPhase='商品报表已核对';update();
   return report;
  }
  async function readOrders(){
   update();
   const report=await readData(page,{report:'orders',start,end},{preserveCells:true,onPage:({rows,total})=>ordersProgress('订单 '+rows+' / '+total)});
   const orders=parseList(report,start,end);
   const inTask=o=>window&&(!o.fields['组件类型']||o.fields['组件类型'].includes('商品')||products.some(t=>o.name.includes(t.keyword)))&&(o.day>=window.start||o.fields['结束消耗时间']>=window.start||o.status==='加热中');
   const candidates=orders.filter(o=>(inTask(o)||needsDetail(o))&&o.type.includes('短视频')&&(!o.status.includes('取消')||o.c||inTask(o))&&!o.status.includes('待支付'))
    .map(o=>({id:o.id,status:o.status,spend:o.c/100,spendStart:o.fields['开始消耗时间']||'-',spendEnd:o.fields['结束消耗时间']||'-'}));
   if(candidates.length){
    verify(account,await identify());
    const ids=new Set(candidates.map(o=>o.id));
    const cache=settled?settled(account.id,orders).filter(o=>ids.has(o.id)):[];
    const details=await readDetails({orders:candidates,asOf:report.capturedAt},page,'./',cache,null,{includeCancelled:!!window,timeout:85000,attempts:2,delay:350,
     progress:(i,n)=>{signal.throwIfAborted();ordersProgress('素材明细 '+i+' / '+n+'（复用 '+cache.length+' 笔）')}});
    if(details.length!==candidates.length)throw Error('订单详情不完整，未入库');
    merge(orders,details);
   }
   ordersProgress('订单已核对');
   return {orders,report};
  }
  const [{orders,report},productReport]=await Promise.all([readOrders(),readProducts()]);
  const productRuns=[];
  if(window){
   const report=productReport;
   for(const task of products){
    const record=goods.build(task,orders,report,Date.now(),window);
    productRuns.push({t:task.t,record});
   }
  }
  progress(label+' · 复核身份');
  verify(account,await identify());
  if(changed)throw Error('采集期间账户上下文变化，本轮未入库');
  signal.throwIfAborted();
  return {account,orders,productRuns,source:(automatic?'定时':'手动')+' · '+start+' 至 '+end,at:Date.now(),report:{columns:report.columns,cells:report.rowCells,summary:report.summary,capturedAt:report.capturedAt}};
 }finally{
  await analysis?.close().catch(()=>{});
  await page?.close().catch(()=>{});
  await browser?.close().catch(()=>{});
  readWindow.cancelOn(null);
 }
}
const identify=()=>collect({identityOnly:true,progress:()=>{},signal:AbortSignal.timeout(45000)});
module.exports={collect,identify,parseList,merge,verify};
