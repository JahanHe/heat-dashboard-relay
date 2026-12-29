'use strict';
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {day,open,root}=require('./db.cjs');
const {collect,identify,verify}=require('./collect.cjs');
const address='127.0.0.1',port=17863,origin='http://'+address+':'+port;
function range(query){
 const now=Date.now();
 const days=Number(query.days??2);
 if(!Number.isInteger(days)||days<1||days>31)throw Error('采集天数应为 1 至 31 天');
 const start=query.start||day(now-(days-1)*86400000),end=query.end||day(now);
 if([start,end].some(x=>!/^\d{4}-\d\d-\d\d$/.test(x)||!Number.isFinite(Date.parse(x))||day(Date.parse(x))!==x)||end<start||end>day()||Date.parse(end)-Date.parse(start)>30*86400000)throw Error('请选有效的采集日期，每次最多 31 天');
 return {start,end};
}
function message(e){
 if(e.code==='ACCOUNT_LOGIN_REQUIRED'||/未登录|登录过期|登录失效/.test(e.message))return '请在专用 Chrome 扫码登录后再试';
 if(e.code?.startsWith('ACCOUNT_'))return '未核实当前账号，检查登录和账号信息页后再试';
 if(e.code==='ERR_SQLITE_ERROR'||e.code==='ENOSPC')return '数据库写入失败，请检查磁盘空间及权限';
 if(/^[\u4e00-\u9fff]/.test(e.message))return e.message.split(/[：\n]/)[0].slice(0,80);
 if(e.name==='TimeoutError')return '官网查询超时，请检查登录、网络或缩短采集范围';
 return '采集未完成，请检查登录状态、平台权限及订单字段';
}
function service(store,readBrowser=collect,readIdentity=identify,notify=()=>{}){
 const {sql}=store;
 const option=(key,fallback)=>JSON.parse(sql('SELECT value FROM options WHERE key=?').get(key)?.value??JSON.stringify(fallback));
 const save=(key,v)=>sql('INSERT OR REPLACE INTO options VALUES(?,?)').run(key,JSON.stringify(v));
 const state={minutes:30,days:2,running:false,hold:option('hold',false),checking:false,current:null,identityNote:'等待核验',
  busy:false,info:'',error:'',next:0,revision:Date.now(),serial:Date.now()*1000};
 let timer,controller,fullDue=0,epoch=0;
 const due=new Map();
 const event=msg=>sql('INSERT INTO events VALUES(?,?)').run(Date.now(),msg);
 const localTasks=()=>store.tasks().filter(t=>t.k===state.current?.k);
 const bump=()=>{state.revision++};
 let queued=false;
 function changed(){
  state.serial++;
  if(queued)return;
  queued=true;
  queueMicrotask(()=>{queued=false;notify(state)});
 }
 function schedule(reset=false){
  changed();
  clearTimeout(timer);state.next=0;
  if(reset)due.clear();
  const active=localTasks().filter(t=>t.enabled&&!state.hold);
  for(const t of active)if(!due.has(t.t))due.set(t.t,Date.now()+t.minutes*60000);
  state.taskTimers=active.length;
  state.nextFull=state.running&&!state.busy?fullDue:0;
  if(state.busy||state.checking)return;
  const next=Math.min(state.running?fullDue:Infinity,...active.map(t=>due.get(t.t)));
  if(!Number.isFinite(next))return;
  state.next=next;
  timer=setTimeout(()=>{
   const now=Math.max(next,Date.now());
   const selected=active.filter(t=>due.get(t.t)<=now);
   if(state.running&&fullDue<=now)runFull(range({days:state.days}),true);
   else if(selected.length)runTasks(selected,true);
  },Math.max(0,next-Date.now()));
  timer.unref();
 }
 function offline(note){
  epoch++;
  if(state.current||state.identityNote!==note)bump();
  state.current=null;state.identityNote=note;state.running=false;
  controller?.abort();schedule(true);
 }
 function remember(account,k,checked){
  const changed=account.id!==state.current?.id;
  if(changed){
   const settings=option('timer:'+account.id,{days:2,minutes:30});
   Object.assign(state,settings);
   state.hold=option('hold',false)||option('hold:'+account.id,false);
   due.clear();
  }
  state.current={...account,k,checked};
  state.identityNote='已核验';bump();
  return changed;
 }
 async function check(trigger=false){
  if(state.busy||state.checking)throw Error('正在读取，请稍后再试');
  const start=epoch;
  state.checking=true;schedule();
  let justLogged=false;
  try{
   const a=await readIdentity();
   if(start!==epoch)return state;
   if(!a.channel)throw Error('官网未返回绑定视频号');
   const time=Date.now(),k=store.identify(a,time);
   const changed=remember(a,k,time);
   if(changed){state.running=false;state.info='';state.error=''}
   justLogged=trigger&&changed;
  }catch(e){
   if(start===epoch)offline(message(e));
  }finally{
   state.checking=false;schedule();
  }
  if(justLogged&&!state.hold){
   const selected=localTasks().filter(t=>t.onLogin);
   if(selected.length)runTasks(selected,true,'登录更新');
  }
  return state;
 }
 function runTasks(selected,auto,reason){
  if(!state.current||!selected.length||selected.some(t=>t.k!==state.current.k))throw Error('请先登录并核验该任务所属账户');
  return run(range({days:Math.max(...selected.map(t=>t.days))}),auto,selected,reason);
 }
 function runFull(dates,automatic){
  const selected=localTasks();
  // 以一次官网读取覆盖当前账户的全部任务，并保留用户选择范围的全户数据。
  const start=selected.reduce((d,t)=>Math.min(d,Date.parse(dates.end)-(t.days-1)*86400000),Date.parse(dates.start));
  return run({start:day(start),end:dates.end},automatic,selected,automatic?'全户定时':'全户手动',dates.start);
 }
 async function run(dates,automatic,selected=[],reason='',fullStart=''){
  state.busy=true;state.error='';schedule();
  controller=new AbortController();
  const {signal}=controller,expected=state.current;
  try{
   state.info='准备读取';
   const products=selected.filter(t=>t.productId);
   const filters=selected.filter(t=>!t.productId).map(t=>({...t,start:day(Date.parse(dates.end)-(t.days-1)*86400000)}));
   const within=(t,o)=>o.day>=t.start&&o.day<=dates.end;
   const inAccount=o=>!!fullStart&&o.day>=fullStart&&o.day<=dates.end;
   const needsDetail=o=>!selected.length||inAccount(o)||filters.some(t=>within(t,o)&&(!t.keyword||o.name?.includes(t.keyword))&&(!t.goal||!o.goal||o.goal===t.goal));
   const result=await readBrowser({...dates,automatic,signal,expected,products,needsDetail,settled:store.settled,progress:t=>{if(t!==state.info){state.info=t;changed()}}});
   signal.throwIfAborted();
   if(expected)verify(expected,result.account);
   if(selected.length){
    result.taskIds=selected.map(t=>t.t);
    const start=!fullStart&&products.length&&!filters.length?result.productRuns?.[0]?.record.start:dates.start;
    result.source=(reason||(automatic?'任务定时':'任务手动'))+' · '+selected.map(t=>t.name).join('、')+' · '+start+' 至 '+dates.end;
    if(result.orders.some(o=>filters.some(t=>within(t,o)&&(!t.keyword||o.name?.includes(t.keyword))&&t.goal&&!o.goal)))throw Error('官网列表缺少优先提升目标，无法按该任务筛选');
    const goodsIds=new Set((result.productRuns||[]).flatMap(run=>run.record.orders.map(o=>o.id)));
    if(products.some(t=>!result.productRuns?.some(r=>r.t===t.t)))throw Error('缺少商品任务明细');
    result.orders=result.orders.filter(o=>inAccount(o)||goodsIds.has(o.id)||filters.some(t=>matchesTask(t,o)&&within(t,o)));
   }
   store.backup('最近一次每日采集前');
   const k=store.commit(result);
   remember(result.account,k,result.at);
   if(readBrowser===collect&&result.productRuns?.length&&!state.audienceBusy){
    const audience=require('./audience.cjs');
    const items=result.productRuns.flatMap(({record})=>{
     const ids=new Set(record.productId.split(','));
     return record.orders.filter(o=>o.materials?.some(v=>ids.has(v.productId)));
    });
    state.audienceBusy=true;state.audienceError='';
    Promise.resolve().then(()=>{
     for(const t of products)audience.orders(store,t,true);
     return audience.fill(store,state.current,items);
    })
     .catch(()=>{state.audienceError='画像暂未更新，保留上次结果'})
     .finally(()=>{state.audienceBusy=false;changed()});
   }
   state.info=result.account.name+' · 尾号 '+result.account.id.slice(-5)+' · 已保存 '+result.orders.length+' 笔';
   if(sql('SELECT 1 FROM accounts WHERE k=? AND legacy=1').get(k))state.info+=' · 已关联旧档';
   if(state.running&&fullStart)fullDue=Date.now()+state.minutes*60000;
   for(const t of selected)due.set(t.t,Date.now()+t.minutes*60000);
   try{event(state.info)}catch{state.error='数据已保存，本次日志未写入'}
  }catch(e){
   state.running=false;
   state.error=signal.aborted?'':message(e);
   state.info=signal.aborted?'已暂停，本轮未写入':'本轮未写入，定时采集已暂停';
   if(!signal.aborted){
    if(e.code?.startsWith('ACCOUNT_')||/账号已切换|扫码登录|重新登录|异地登录|账户上下文|未连接/.test(state.error))offline(state.error);
    else if(selected.some(t=>t.enabled||t.onLogin)){state.hold=true;save('hold:'+expected.id,true)}
   }
   try{event([state.error,state.info].filter(Boolean).join(' · '))}catch{}
  }finally{
   state.busy=false;controller=null;schedule();
  }
 }
 function action(type,q={}){
  if(type==='stopFull'){
   if(Number(q.k)!==state.current?.k)throw Error('登录账户已切换');
   state.running=false;fullDue=0;schedule();
   if(!state.busy)state.info='已停止全户定时刷新';
   return state;
  }
  if(type==='pause'){
   state.running=false;state.hold=true;save('hold',true);controller?.abort();schedule(true);
   state.info=state.busy?'正在停止':'自动更新已暂停';state.error='';
   return state;
  }
  if(state.busy||state.checking)throw Error('正在读取，请稍后再试');
  if(type==='resume'){
   if(state.current)save('hold:'+state.current.id,false);
   state.hold=false;save('hold',false);schedule(true);state.info='已恢复按任务设置自动更新';state.error='';
  }else if(type==='task'){
   const val={...q};
   for(const key of ['k','t','days','minutes','onLogin','enabled'])if(val[key]!=null)val[key]=Number(val[key]);
   const current=val.t&&store.tasks().find(x=>x.t===val.t);
   if(current?.productId)Object.assign(val,{author:current.author,goal:current.goal,keyword:current.keyword,days:current.days});
   const t=store.setTask(val);
   due.delete(t);bump();schedule();
  }else if(type==='runTask'){
   const selected=localTasks().filter(t=>t.t===Number(q.t));
   void runTasks(selected,false);
  }else if(type==='start'||type==='refresh'||type==='settings'){
   if(q.k&&Number(q.k)!==state.current?.k)throw Error('登录账户发生变化，请重新核验');
   if(!state.current)throw Error('请先核验当前登录账户');
   const days=Number(q.days??state.days),minutes=Number(q.minutes??state.minutes);
   const dates=range(type==='refresh'?{...q,days}:{days});
   if(!Number.isInteger(minutes)||minutes<1||minutes>1440)throw Error('刷新间隔应为 1 至 1440 分钟');
   const resumeAt=type==='start'&&q.nextFull!=null?Number(q.nextFull):null;
   if(resumeAt!==null&&(!Number.isSafeInteger(resumeAt)||resumeAt<=Date.now()||resumeAt>Date.now()+minutes*60000))throw Error('下次刷新时间无效');
   if(type!=='refresh'){
    if(state.current)save('timer:'+state.current.id,{days,minutes});
    Object.assign(state,{days,minutes});
   }
   if(resumeAt!==null){state.running=true;fullDue=resumeAt;schedule()}
   else if(type==='settings'){fullDue=Date.now()+minutes*60000;schedule();state.info='已保存刷新设置';state.error=''}
   else{
    if(type==='start')state.running=true;
    if(type==='refresh'&&(q.start||q.end))void run(dates,false);
    else void runFull(dates,type==='start');
   }
  }else throw Error('不支持该操作');
  return state;
 }
 schedule();
 return {state,action,check,offline};
}
function matchesTask(t,o){
 return (!t.author||o.author===t.author)&&(!t.goal||o.goal===t.goal)&&(!t.keyword||o.name?.includes(t.keyword));
}
function records(store,q){
 const {sql}=store;
 const opts={};
 for(const key of ['at','b','k'])if(q[key]){
  opts[key]=Number(q[key]);if(!Number.isSafeInteger(opts[key])||opts[key]<1)throw Error('无效编号');
 }
 if(q.id){
  if(!opts.k||!/^\d+(_\d+)+$/.test(q.id))throw Error('请指定账户和完整订单号');
  opts.id=q.id;
 }
 const accounts=sql('SELECT * FROM accounts ORDER BY k').all();
 const orders=store.read(opts);
 const tasks=store.tasks();
 if(!q.id&&!q.videos){
  for(const t of tasks)if(t.productId){
   t.goods=store.productData(t.t,opts.at);
   if(t.goods){
    Object.assign(t,store.productHistory(t,t.goods,opts.at));
    const targets=new Map(sql('SELECT id,target,bid FROM checkout WHERE t=? AND k=? AND id IS NOT NULL').all(t.t,t.k).map(r=>[r.id,r]));
    for(const g of [t.goods,...t.history])for(const o of g.orders){
     const r=targets.get(o.id);if(r){o.target=r.target;o.bid=r.bid??o.bid}
    }
   }
  }
  for(const a of accounts){
   const view=orders.filter(o=>o.k===a.k);
   a.orders=view.length;a.c=view.reduce((sum,o)=>sum+o.c,0);
  }
  for(const o of orders)o.taskIds=tasks.filter(t=>t.k===o.k&&matchesTask(t,o)).map(t=>t.t);
 }
 if(q.id){
  const get=sql('SELECT items FROM clips WHERE hash=?');
  const selected=orders.find(o=>o.hash);
  return {accounts,orders,clips:selected?JSON.parse(get.get(selected.hash).items):[],clipAt:selected?.at};
 }
 if(q.videos){
  const get=sql('SELECT items FROM clips WHERE hash=?');
  const list=[];
  // 旧档 25 日只有日末素材合计，若当天已有新明细，不能再把旧汇总叠加。
  const legacy=accounts.find(a=>a.legacy)?.k;
  const daily=sql("SELECT value FROM archive WHERE key='videos-2026-12-25'").get();
  const old=orders.filter(o=>o.k===legacy&&o.day==='2026-12-25');
  if(daily&&old.length&&!opts.b&&old.every(o=>!o.hash||!o.c)&&Math.max(...old.map(o=>o.at))>=Date.parse('2026-12-25T23:30:00+08:00')){
   const {rows}=JSON.parse(daily.value);
   if(Math.round(rows.reduce((s,[,v])=>s+v.c,0))===old.reduce((s,o)=>s+o.c,0)){
    for(const [videoId,v] of rows)list.push({k:legacy,day:'2026-12-25',goal:'直播预约',videoId,...v,estimated:true});
   }
  }
  for(const o of orders){
   if(!o.hash)continue;
   const rows=JSON.parse(get.get(o.hash).items);
   const exact=rows.every(v=>Number.isFinite(v.spendYuan))&&rows.reduce((s,v)=>s+Math.round(v.spendYuan*100),0)===o.c;
   const plays=rows.reduce((s,v)=>s+(v.plays||0),0);
   for(const v of rows)list.push({k:o.k,day:o.day,id:o.id,goal:o.goal,author:v.author||o.author,videoId:v.videoId,title:v.title,p:v.plays,r:v.res,
    c:exact?Math.round(v.spendYuan*100):plays?o.c*(v.plays||0)/plays:null,estimated:!exact});
  }
  return list;
 }
 return {accounts,tasks,orders:orders.map(({fields,metrics,hash,...o})=>({...o,video:!!hash})),
  batches:sql('SELECT * FROM batches ORDER BY at DESC,b DESC').all(),
  events:sql('SELECT * FROM events ORDER BY at DESC LIMIT 60').all()};
}
// 只保留当前轮明细和上一轮到当前轮的变化。跨轮断线时返回完整首页。
function dashboard(store,state){
 const render=require('./panel.js');
 let full,delta,products;
 return q=>{
  const version=state.revision+'-'+day();
  if(full?.version!==version){
   const {accounts,tasks,orders,batches}=records(store,{});
   const next={version,revision:state.revision,accounts,tasks:[],orders,batches};
   const byTask=new Map();
   for(const t of tasks){
    if(!t.goods){next.tasks.push(t);continue}
    byTask.set(t.t,t);
    const {goods,history,samples,catalog,...fields}=t;
    next.tasks.push({...fields,goods:{end:goods.end},preview:render(t,state.current?.k??null)});
   }
   if(full){
    delta={base:full.version,version,revision:state.revision};
    for(const name of ['accounts','tasks','orders','batches']){
     const old=new Map(full[name].map((x,i)=>[JSON.stringify(x),i]));
     delta[name]=next[name].map(x=>old.get(JSON.stringify(x))??x);
    }
   }
   products=byTask;full=next;
  }
  if(q.view){
   if(q.version!==version)throw Error('数据已更新，请稍后重新查看');
   const t=products.get(Number(q.view));
   if(!t)throw Error('任务不存在');
   const period={key:q.key};
   if(q.key==='custom')Object.assign(period,{from:q.from,to:q.to});
   return render(t,state.current?.k??null,period,q.detail==='1');
  }
  return delta&&q.since===delta.base?delta:full;
 };
}
function serve(store,portNumber=port,readBrowser,readIdentity){
 const streams=new Set();
 const frame=s=>'data: '+JSON.stringify(s)+'\n\n';
 function publish(s){
  if(!streams.size)return;
  const text=frame(s);
  for(const res of streams)res.writableNeedDrain?res.destroy():res.write(text);
 }
 const control=service(store,readBrowser,readIdentity,publish);
 const heartbeat=setInterval(()=>publish(control.state),15000).unref();
 const {state,action}=control;

 const overview=dashboard(store,state);
 const pay=require('./payments.cjs')(store);
 const sweep=setInterval(async()=>{
  const live=store.sql('SELECT DISTINCT k FROM cashier').all();
  for(const {k} of live)if(state.current?.k===k&&!state.busy&&!state.checking){
   try{await pay.request({k,action:'refresh'})}catch(e){if(!e.message.includes('正在核对订单'))console.warn('支付回查暂未完成',k,e.code||e.name)}
  }
  store.sql('DELETE FROM cashier WHERE expires<=?').run(Date.now());
 },20000);
 sweep.unref();
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader('X-Content-Type-Options','nosniff');
  const json=(data,status=200)=>{
   const text=JSON.stringify(data);
   res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');
   if(text.length<1024||!/(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding']||''))return res.end(text);
   res.setHeader('Vary','Accept-Encoding');
   require('node:zlib').gzip(text,{level:1},(err,buf)=>{
    if(!err)res.setHeader('Content-Encoding','gzip');
    res.end(err?text:buf);
   });
  };
  try{
   const host=address+':'+server.address().port;
   if(req.headers.host!==host||req.headers.origin&&req.headers.origin!=='http://'+host||req.headers['sec-fetch-site']==='cross-site')return json({},403);
   const u=new URL(req.url,origin),q=Object.fromEntries(u.searchParams);
   if(u.pathname==='/payments'){
    if(req.method!=='POST'||req.headers.origin!=='http://'+host||req.headers['x-heat']!=='1')return json({},403);
    return json(await pay.request(q));
   }
   if(req.method==='GET'){
    if(['/', '/app.js','/panel.js'].includes(u.pathname)){
     const html=u.pathname==='/';
     const file=fs.readFileSync(path.join(__dirname,html?'index.html':u.pathname.slice(1)));
     res.writeHead(200,{'Content-Type':(html?'text/html':'text/javascript')+'; charset=utf-8'});return res.end(file);
    }
    if(u.pathname==='/events'){
     res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no'});
     streams.add(res);
     res.once('close',()=>streams.delete(res));
     return res.write(frame(state));
    }
    if(u.pathname==='/state')return json(state);
    if(u.pathname==='/audience'){
     const task=store.tasks().find(t=>t.t===Number(q.t)&&t.k===Number(q.k)&&t.productId);
     if(!task)return json({error:'商品与账户不匹配'},404);
     return json(require('./audience.cjs').read(store,task));
    }
    if(u.pathname==='/data')return json(q.summary||q.view?overview(q):records(store,q));
   }else if(req.method==='POST'&&req.headers['x-heat']==='1'){
    if(u.pathname==='/lan'){
     if(req.headers.origin!==origin||portNumber!==port)return json({},403);
     return json(await require('./lan.cjs')(req));
    }
    if(u.pathname==='/identify')return json(await control.check(true));
    if(u.pathname==='/official'){
     if(state.busy)throw Error('请先暂停采集，再切换登录');
     await require('./browser.cjs').official();
     return json({ok:true});
    }
    if(u.pathname==='/export'){
     let size=0;const chunks=[];
     for await(const chunk of req){size+=chunk.length;if(size>32000000)throw Error('导出过大，请缩小范围');chunks.push(chunk)}
     const rows=JSON.parse(Buffer.concat(chunks));
     const cell=x=>{let s=String(x??'');if(/^[\s]*[=+@-]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};
     const csv=rows.map(row=>row.map(cell).join(',')).join('\r\n');
     const name='加热数据-'+Date.now()+'.csv';
     fs.writeFileSync(path.join(root,'导出数据',name),'\ufeff'+csv,{flag:'wx',mode:0o600});
     return json({name});
    }
    return json(action(u.pathname.slice(1),q));
   }
   json({},404);
  }catch(e){json({error:message(e)},400)}
 });
 server.once('close',()=>{clearInterval(sweep);clearInterval(heartbeat)});
 if(require.main===module)server.once('listening',()=>require('./login.cjs')(control));
 return server.listen(portNumber,address);
}
module.exports={serve,service,records,range,dashboard};
if(require.main===module){
 process.umask(0o077);
 const [cmd,start,end]=process.argv.slice(2);
 if(!cmd)serve(open());
 else{
  const q=new URLSearchParams();
  if(start&&cmd==='refresh'){q.set('start',start);q.set('end',end||start)}
  if(start&&cmd==='runTask')q.set('t',start);
  if(start&&cmd==='start'){q.set('minutes',start);if(end)q.set('days',end)}
  if(!['state','refresh','start','pause','identify','runTask','resume'].includes(cmd))throw Error('支持 state、identify、refresh、runTask、start、pause 或 resume');
  fetch(origin+'/'+cmd+'?'+q,{method:cmd==='state'?'GET':'POST',headers:{'X-Heat':'1'}}).then(async r=>{
   if(!r.ok)process.exitCode=1;
   console.log(await r.json());
  }).catch(()=>{console.error('本地数据服务未运行');process.exitCode=1});
 }
}
