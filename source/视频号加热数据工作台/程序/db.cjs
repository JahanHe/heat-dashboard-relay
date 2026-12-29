'use strict';
const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs'), path=require('node:path');
const root=path.dirname(__dirname);
const day=(ms=Date.now())=>new Date(ms+28800000).toISOString().slice(0,10);
const owner='示例企业有限公司';
function open(file=path.join(root,'数据库/heat.db')){
 const db=new DatabaseSync(file);
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS accounts(k INTEGER PRIMARY KEY,wx TEXT UNIQUE,name TEXT NOT NULL,legacy INTEGER UNIQUE);
 CREATE TABLE IF NOT EXISTS tasks(
  t INTEGER PRIMARY KEY,k INTEGER NOT NULL REFERENCES accounts,name TEXT NOT NULL,
  author TEXT NOT NULL,goal TEXT NOT NULL,keyword TEXT NOT NULL,
  days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 31),minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 1440),
  onLogin INTEGER NOT NULL CHECK(onLogin IN (0,1)),enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),lastAt INTEGER);
 CREATE TABLE IF NOT EXISTS batches(b INTEGER PRIMARY KEY,k INTEGER NOT NULL REFERENCES accounts,at INTEGER NOT NULL,source TEXT NOT NULL,n INTEGER NOT NULL, UNIQUE(k,at,source));
 CREATE TABLE IF NOT EXISTS products(t INTEGER PRIMARY KEY REFERENCES tasks,productId TEXT NOT NULL,productName TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS product_runs(t INTEGER NOT NULL REFERENCES products,b INTEGER NOT NULL REFERENCES batches,payload BLOB NOT NULL,PRIMARY KEY(t,b));
 CREATE TABLE IF NOT EXISTS clips(hash TEXT PRIMARY KEY,items TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS snapshots(b INTEGER NOT NULL REFERENCES batches,id TEXT NOT NULL,data TEXT NOT NULL,hash TEXT REFERENCES clips,PRIMARY KEY(b,id)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS by_order ON snapshots(id,b);
 CREATE TABLE IF NOT EXISTS reports(b INTEGER PRIMARY KEY REFERENCES batches, value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS archive(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS events(at INTEGER NOT NULL,message TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS options(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE VIEW IF NOT EXISTS current_orders AS
 SELECT k,id,b,at,source,data,hash FROM batches JOIN snapshots USING(b)
 WHERE b=(SELECT z.b FROM batches z JOIN snapshots y ON z.b=y.b WHERE z.k=batches.k AND y.id=snapshots.id ORDER BY z.at DESC,z.b DESC LIMIT 1);`);
 db.exec(`CREATE TABLE IF NOT EXISTS checkout(
 k INTEGER NOT NULL REFERENCES accounts,t INTEGER NOT NULL REFERENCES products,batch TEXT NOT NULL,
 name TEXT NOT NULL,budget INTEGER NOT NULL,product TEXT NOT NULL,vid TEXT NOT NULL,author TEXT NOT NULL,
 goal TEXT,bid REAL,target TEXT,id TEXT,status TEXT NOT NULL,due INTEGER,discount INTEGER,quick INTEGER,
 checked INTEGER NOT NULL,claimed INTEGER,PRIMARY KEY(k,batch,name),UNIQUE(k,id));
 CREATE TABLE IF NOT EXISTS cashier(k INTEGER,t INTEGER,ids TEXT,expires INTEGER,code TEXT,PRIMARY KEY(k,t,ids));`);
 const sql=s=>db.prepare(s);
 function transaction(fn){
  db.exec('BEGIN IMMEDIATE');
  try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}
 }
 transaction(()=>{
  if(!sql('PRAGMA table_info(checkout)').all().some(x=>x.name==='reserved'))db.exec('ALTER TABLE checkout ADD COLUMN reserved INTEGER');
  if(!sql('PRAGMA table_info(checkout)').all().some(x=>x.name==='paidAt'))db.exec('ALTER TABLE checkout ADD COLUMN paidAt TEXT; ALTER TABLE checkout ADD COLUMN returned INTEGER DEFAULT 0; ALTER TABLE checkout ADD COLUMN returnedAt TEXT');
  const fields=sql('PRAGMA table_info(accounts)').all().map(x=>x.name);
  if(!fields.includes('channel'))db.exec('ALTER TABLE accounts ADD COLUMN channel TEXT');
  if(!fields.includes('checked'))db.exec('ALTER TABLE accounts ADD COLUMN checked INTEGER');
 });
 function identify({id,name,channel},at=Date.now()){
  assert(typeof id==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(id)&&typeof name==='string'&&name.trim(),'加热账户身份不完整');
  assert(channel==null||typeof channel==='string','绑定视频号格式无效');
  assert(Number.isSafeInteger(at)&&at>0,'账户核验时间无效');
  return sql(`INSERT INTO accounts(wx,name,channel,checked) VALUES(?,?,?,?)
   ON CONFLICT(wx) DO UPDATE SET name=excluded.name,channel=coalesce(excluded.channel,channel),checked=excluded.checked
   WHERE checked IS NULL OR checked<=excluded.checked RETURNING k`).get(id,name.trim(),channel?.trim()||null,at)?.k
   ??sql('SELECT k FROM accounts WHERE wx=?').get(id).k;
 }
 const tasks=()=>sql(`SELECT tasks.*,products.productId,products.productName,
  json_extract(options.value,'$.targetRoi') AS targetRoi,json_extract(options.value,'$.historyStart') AS historyStart
  FROM tasks LEFT JOIN products USING(t) LEFT JOIN options ON options.key='product:'||tasks.k||':'||tasks.t ORDER BY k,t`).all();
 function setTask({t,k,name,author='',goal='',keyword='',days=2,minutes=30,onLogin=0,enabled=0}){
  assert(Number.isSafeInteger(k)&&k>0&&sql('SELECT 1 FROM accounts WHERE k=?').get(k),'投放账户不存在');
  assert([name,author,goal,keyword].every(x=>typeof x==='string'&&!x.includes('\0')&&x.length<=256)&&name.trim(),'任务名称或筛选条件无效');
  assert(Number.isInteger(days)&&days>=1&&days<=31,'采集天数应为 1 至 31 天');
  assert(Number.isInteger(minutes)&&minutes>=1&&minutes<=1440,'刷新间隔应为 1 至 1440 分钟');
  assert([onLogin,enabled].every(v=>v===0||v===1),'自动更新设置无效');
  const values=[name.trim(),author.trim(),goal.trim(),keyword.trim(),days,minutes,onLogin,enabled,k];
  if(t==null)return sql('INSERT INTO tasks(name,author,goal,keyword,days,minutes,onLogin,enabled,k) VALUES(?,?,?,?,?,?,?,?,?)').run(...values).lastInsertRowid;
  assert(Number.isSafeInteger(t)&&t>0,'任务编号无效');
  const updated=sql('UPDATE tasks SET name=?,author=?,goal=?,keyword=?,days=?,minutes=?,onLogin=?,enabled=? WHERE k=? AND t=?').run(...values,t);
  assert(updated.changes,'任务与投放账户不匹配');
  return t;
 }
 const batch=sql('INSERT INTO batches(k,at,source,n) VALUES(?,?,?,?) ON CONFLICT(k,at,source) DO NOTHING');
 const insert=sql('INSERT INTO snapshots VALUES(?,?,?,?)');
 const videos=sql('INSERT OR IGNORE INTO clips VALUES(?,?)');
 const prev=sql('SELECT data FROM snapshots JOIN batches USING(b) WHERE k=? AND id=? AND at<=? ORDER BY at DESC,b DESC LIMIT 1');
 // 现金扣款和订单履约分别核对。迟到的列表不能把已付款订单放回付款队列。
 const syncStatus=sql(`UPDATE checkout SET status=CASE
  WHEN ?='待支付' AND paidAt IS NOT NULL THEN '已支付 · 官网待同步'
  WHEN ?='待支付' AND status<>'待支付' THEN status ELSE ? END,checked=?
  WHERE k=? AND id=? AND checked<=?`);
 function syncOrder(k,id,status,at){
  if(status&&status!=='-')syncStatus.run(status,status,status,at,k,id,at);
 }
 function save(k,at,source,orders){
  assert(Number.isSafeInteger(at)&&at>0&&source);
  const result=batch.run(k,at,source,orders.length);
  if(!result.changes)return;
  for(const {rows,...o} of orders){
   assert(/^\d+(?:_\d+)+$/.test(o.id)&&typeof o.id==='string'&&o.status&&/^\d{4}-\d\d-\d\d$/.test(o.day),'订单字段缺失');
   assert(Number.isSafeInteger(o.c)&&o.c>=0,'无效消耗');
   for(const m of [o.p,o.r,o.budget])assert(m==null||Number.isSafeInteger(m)&&m>=0,'订单指标异常');
   if(!o.author||!o.name||o.budget==null||!o.goal||!o.start){
    const old=JSON.parse(prev.get(k,o.id,at)?.data||'{}');
    for(const key of ['author','name','goal','start'])if(!o[key]&&old[key])o[key]=old[key];
    o.budget??=old.budget??null;
   }
   let hash=null;
   if(rows?.length){
    assert(rows.every(v=>typeof v.videoId==='string'&&v.videoId)&&new Set(rows.map(v=>v.videoId)).size===rows.length,'素材编号缺失或重复');
    const json=JSON.stringify(rows);
    hash=createHash('sha256').update(json).digest('hex');
    videos.run(hash,json);
   }
   insert.run(result.lastInsertRowid,o.id,JSON.stringify(o),hash);
  }
 }
 function migrate(){
  return transaction(()=>{
   db.exec("INSERT OR IGNORE INTO accounts(name,legacy) VALUES ('示例企业有限公司',1)");
   const k=sql('SELECT k FROM accounts WHERE legacy=1').get().k;
   const put=sql('INSERT OR IGNORE INTO archive VALUES(?,?)');
   require('./migrate.cjs')({save:(...args)=>save(k,...args),archive:(key,v)=>put.run(key,JSON.stringify(v))});
  });
 }
 function commit({account,at,source,orders,report,taskIds=[],productRuns=[]}){
  return transaction(()=>{
   const {id,name}=account;
   assert(Array.isArray(taskIds)&&taskIds.every(t=>Number.isSafeInteger(t)&&t>0)&&new Set(taskIds).size===taskIds.length,'任务编号无效或重复');
   const old=sql('SELECT k FROM accounts WHERE legacy=1 AND wx IS NULL').get();
   // 旧采集器只核验了主体和尾号，必须再由官网完整原单号交叉确认。
   if(old&&name===owner&&typeof id==='string'&&id.endsWith('90001')){
    const same=sql('SELECT 1 FROM snapshots JOIN batches USING(b) WHERE k=? AND id=? LIMIT 1');
    if(orders.some(o=>same.get(old.k,o.id))){
     const k=sql('SELECT k FROM accounts WHERE wx=?').get(id)?.k;
     if(k){
      sql('UPDATE batches SET k=? WHERE k=?').run(k,old.k);
      sql('UPDATE tasks SET k=? WHERE k=?').run(k,old.k);
      sql('DELETE FROM accounts WHERE k=?').run(old.k);
      sql('UPDATE accounts SET legacy=1 WHERE k=?').run(k);
     }else sql('UPDATE accounts SET wx=? WHERE k=?').run(id,old.k);
    }
   }
   const k=identify(account,at);
   for(const t of taskIds){
    const updated=sql('UPDATE tasks SET lastAt=max(coalesce(lastAt,0),?) WHERE k=? AND t=?').run(at,k,t);
    assert(updated.changes,'任务与登录账户不匹配');
   }
   save(k,at,source,orders);
   const observed=Date.parse(report?.capturedAt)||at;
   for(const o of orders)syncOrder(k,o.id,o.status,observed);
   for(const {t,record} of productRuns){
    assert(taskIds.includes(t)&&record.productId===sql('SELECT productId FROM products WHERE t=?').get(t)?.productId,'商品任务与账户不符');
    const b=sql('SELECT b FROM batches WHERE k=? AND at=? AND source=?').get(k,at,source).b;
    sql('INSERT OR IGNORE INTO product_runs VALUES(?,?,?)').run(t,b,require('node:zlib').gzipSync(JSON.stringify(record)));
   }
   if(report)sql('INSERT OR IGNORE INTO reports SELECT b,? FROM batches WHERE k=? AND at=? AND source=?').run(JSON.stringify(report),k,at,source);
   return k;
  });
 }
 const unpack=payload=>JSON.parse(require('node:zlib').gunzipSync(payload));
 function productData(t,at=Date.now()){
  const row=sql('SELECT payload FROM product_runs JOIN batches USING(b) WHERE t=? AND at<=? ORDER BY at DESC,b DESC LIMIT 1').get(t,at);
  return row?unpack(row.payload):null;
 }
 function productHistory(task,latest,at=Date.now()){
  const history=[],samples={},result={history,samples};
  if(!task.productId||latest?.productId!==task.productId||!latest.at||!latest.start||!latest.end)return result;
  const targets=new Set(task.productId.split(','));
  const {k,t,productId}=task,ms=86400000,margin=300000,today=day(latest.at);
  const prefix='order-scope:'+k+':'+t+':';
  const scope=sql('SELECT value FROM archive WHERE key BETWEEN ? AND ? ORDER BY key DESC LIMIT 1').get(prefix,prefix+today);
  if(scope){
   const {checked,eligible,reconciliation}=unpack(scope.value);
   if(checked<=at&&Array.isArray(eligible))result.catalog={checked,videos:eligible.filter(v=>targets.has(v.productId)),
    totals:reconciliation?.productId===productId?reconciliation:null};
  }
  const month=new Date(today),recent=day(month.setUTCMonth(month.getUTCMonth()-2,1));
  const first=task.historyStart&&task.historyStart<recent?task.historyStart:recent;
  const covered=new Set(),weeks=new Set();
  // 按实际查询范围切开已覆盖的日期，缺口保留，不向周边补零。
  function include(g){
   const captured=day(g.at);
   let start,end;
   for(let i=Date.parse(first);i<=Date.parse(today);i+=ms){
    const d=day(i);
    if(d<today&&d<captured&&d>=g.start&&d<=g.end&&(d<latest.start||d>latest.end)&&!covered.has(d)){
     start??=d;end=d;covered.add(d);
    }else if(start){
     const during=x=>x.date>=start&&x.date<=end;
     history.push({...g,start,end,rows:g.rows.filter(during),costs:(g.costs||[]).filter(during),
      weeks:(g.weeks||[]).filter(w=>w.start>=start&&w.end<=end)});
     start=null;
    }
   }
  }
  // 采集串行执行，商品读数在上次入库和本次复核账户完成之间。先筛这个区间，再按商品实际时间挑最近值。
  const runs=sql(`SELECT b,at,date(at/1000,'unixepoch','+8 hours','weekday 0') AS week
   FROM product_runs JOIN batches USING(b) WHERE k=? AND t=? AND at BETWEEN ? AND ?
   ORDER BY at DESC,b DESC`).all(k,t,Date.parse(first)-28800000,Math.min(at,latest.at));
  const get=sql('SELECT payload FROM product_runs WHERE t=? AND b=?');
  function load(b){
   const g=unpack(get.get(t,b).payload);
   if(g.productId===productId&&g.at&&g.at<latest.at&&g.start&&g.end&&Array.isArray(g.rows))return g;
  }
  const candidates=[];
  for(const [i,{b,at,week}] of runs.entries()){
   if(!weeks.has(week)){
    const g=load(b);
    if(g){include(g);weeks.add(week)}
   }
   const target=latest.at+Math.floor((at-latest.at+margin)/ms)*ms;
   const distance=Math.max(target-at,(runs[i+1]?.at||0)-target,0);
   if(target<latest.at&&distance<=margin)candidates.push({b,target,distance});
  }
  for(const {b,target,distance} of candidates.sort((a,b)=>a.distance-b.distance)){
   const d=day(target),best=samples[d]?Math.abs(samples[d].at-target):Infinity;
   if(d<first||distance>=best)continue;
   const g=load(b);
   if(!g||d!==day(g.at)||d!==g.end||g.start>d||Math.abs(g.at-target)>margin)continue;
   if(Math.abs(g.at-target)<best){
    const sample=samples[d]={at:g.at,rows:g.rows.filter(x=>x.date===d&&targets.has(x.productId))};
    const week=g.weeks?.find(w=>w.start===g.monday&&w.end===d);
    if(week)sample.week={start:week.start,rows:week.rows.filter(x=>targets.has(x.productId))};
   }
  }
  const key='history:'+k+':'+t+':';
  for(const row of sql('SELECT key,value FROM archive WHERE key BETWEEN ? AND ? ORDER BY key DESC').all(key+first,key+today)){
   const g=unpack(row.value);
   if(row.key===key+g.start&&g.productId===productId&&g.at<=at&&Array.isArray(g.rows))include(g);
  }
  return result;
 }
 function read({at=Date.now(),id,k,b}={}){
  const filter=[],args=[];
  if(k){filter.push('k=?');args.push(k)}
  if(id){filter.push('id=?');args.push(id)}
  if(b){filter.push('b=?');args.push(b)}
  const where=filter.length?' AND '+filter.join(' AND '):'';
  const query=`SELECT k,id,b,at,source FROM batches JOIN snapshots USING(b) WHERE at<=? ${where}`;
  // 先选出每个账号、订单在截止时刻的最后一条，再加载对应明细。
  const picks=id||b?query:`SELECT * FROM (SELECT *,row_number() OVER (PARTITION BY k,id ORDER BY at DESC,b DESC) AS seq FROM (${query})) WHERE seq=1`;
  return sql(`SELECT k,b,at,source,data,hash FROM (${picks}) JOIN snapshots USING(b,id) ORDER BY at DESC,b DESC`).all(at,...args).map(({data,...x})=>({...JSON.parse(data),...x}));
 }
 // 手动和定时均只复用同户、全列一致且三小时内核实的已结束单。
 function settled(wx,orders){
  const k=sql('SELECT k FROM accounts WHERE wx=?').get(wx)?.k;
  if(!k)return [];
  const want=new Map(orders.filter(o=>o.status.startsWith('已结束')).map(o=>[o.id,o]));
  if(!want.size)return [];
  const get=sql('SELECT items FROM clips WHERE hash=?');
  const matches=[];
  for(const o of read({k})){
   const v=want.get(o.id);
   if(!v||!o.hash||!o.fields||o.c!==v.c||!o.captured||!(Date.parse(o.captured)>Date.now()-3*3600000)||JSON.stringify(o.fields)!==JSON.stringify(v.fields))continue;
   const spendEnd=o.fields['结束消耗时间'];
   if(!spendEnd||spendEnd==='-')continue;
   matches.push({id:o.id,author:o.author,captured:o.captured,status:o.status,spendStart:o.fields['开始消耗时间']||'-',spendEnd,spend:o.c/100,plays:o.p,res:o.r,metrics:o.metrics,rows:JSON.parse(get.get(o.hash).items)});
  }
  return matches;
 }
 function backup(label){
  const dest=path.join(root,'数据备份',label+'.db');
  if(fs.existsSync(dest)&&(!label.startsWith('最近')||day(fs.statSync(dest).mtimeMs)===day()))return;
  const tmp=dest+'.'+process.pid+'.tmp';
  sql('VACUUM INTO ?').run(tmp);
  fs.renameSync(tmp,dest);
 }
 return {db,sql,syncOrder,transaction,migrate,identify,tasks,setTask,productData,productHistory,commit,read,backup,settled};
}
module.exports={open,day,root};
if(require.main===module){
 process.umask(0o077);
 const store=open();
 if(process.argv[2]==='migrate')store.migrate();
 const orders=store.read();
 console.log({orders:orders.length,cents:orders.reduce((s,o)=>s+o.c,0),...store.sql('SELECT count(*) snapshots FROM snapshots').get(),...store.sql('SELECT count(*) batches FROM batches').get(),...store.sql('PRAGMA integrity_check').get()});
 store.db.close();
}
