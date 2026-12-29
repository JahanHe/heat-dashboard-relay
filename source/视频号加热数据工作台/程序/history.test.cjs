'use strict';
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {open,day}=require('./db.cjs');
const s=open(':memory:'),pack=g=>gzipSync(JSON.stringify(g));
const time=(date,clock='16:10:00')=>Date.parse(date+'T'+clock+'+08:00');
const k=s.identify({id:'a',name:'甲'}),other=s.identify({id:'b',name:'乙'});
const t=s.setTask({k,name:'课'}),another=s.setTask({k,name:'另一任务'});
for(const id of [t,another])s.sql('INSERT INTO products VALUES(?,?,?)').run(id,'169','课');
const task=s.tasks()[0];
function goods(start,end,at,c){
 const rows=[...new Set([start,end])].map(date=>({date,productId:'169',c}));
 return {start,end,at,productId:'169',orders:[],rows,costs:rows,weeks:[{start,end,rows}]};
}
function run(g,at=g.at,account=k,id=t){
 const b=s.sql("INSERT INTO batches(k,at,source,n) VALUES(?,?,'测试',0)").run(account,at).lastInsertRowid;
 s.sql('INSERT INTO product_runs VALUES(?,?,?)').run(id,b,pack(g));
}
const archive=(g,account=k)=>s.sql('INSERT INTO archive VALUES(?,?)').run('history:'+account+':'+t+':'+g.start,pack(g));
const latest=goods('2026-12-21','2026-12-28',time('2026-12-28'),80);
const original=structuredClone(latest),read=()=>s.productHistory(task,latest,latest.at);
assert.deepEqual(read(),{history:[],samples:{}});
assert.deepEqual(s.productHistory(task,null),read());
run(latest);
run(goods('2026-09-01','2026-09-30',time('2026-09-30'),1));
run(goods('2026-11-01','2026-11-15',time('2026-11-15'),2),undefined,other);
run(goods('2026-11-01','2026-11-14',time('2026-11-14'),3),undefined,k,another);
run({...goods('2026-11-01','2026-11-13',time('2026-11-13'),4),productId:'错'});
run(goods('2026-11-01','2026-11-30',latest.at+1,5));
assert.deepEqual(read(),{history:[],samples:{}});
run(goods('2026-12-07','2026-12-11',time('2026-12-11','16:04:59.999'),10));
run(goods('2026-12-14','2026-12-26',time('2026-12-26','16:15:00'),20),time('2026-12-26','16:15:04'));
const near=goods('2026-12-14','2026-12-27',time('2026-12-27','16:09:00'),30);
near.rows.push({date:'2026-12-27',productId:'其他',c:99});
run(near);
run(goods('2026-12-14','2026-12-27',time('2026-12-27','16:12:00'),40));
run(goods('2026-12-14','2026-12-27',time('2026-12-27','21:00:00'),50));
const ranges=()=>read().history.map(g=>[g.start,g.end,g.rows.map(x=>x.c)]);
assert.deepEqual(ranges(),[['2026-12-14','2026-12-20',[50]],['2026-12-07','2026-12-10',[10]]]);
assert.deepEqual(read().samples,{
 '2026-12-26':{at:time('2026-12-26','16:15:00'),rows:[{date:'2026-12-26',productId:'169',c:20}]},
 '2026-12-27':{at:near.at,rows:[near.rows[1]]}
});
// 事后回填可补完整日期，不能当作入库当天的同期读数。
run(goods('2026-11-22','2026-11-23',time('2026-11-24'),60));
archive(goods('2026-09-01','2026-09-30',latest.at,1));
archive(goods('2026-10-01','2026-10-31',latest.at,70));
archive(goods('2026-11-01','2026-11-30',latest.at,2),other);
archive({...goods('2026-11-01','2026-11-30',latest.at,3),productId:'错'});
archive(goods('2026-12-01','2026-12-28',latest.at,90));
assert.deepEqual(ranges(),[
 ['2026-12-14','2026-12-20',[50]],['2026-12-07','2026-12-10',[10]],
 ['2026-11-22','2026-11-23',[60,60]],['2026-12-01','2026-12-06',[90]],
 ['2026-12-11','2026-12-13',[]],['2026-10-01','2026-10-31',[70,70]]
]);
const {history,samples}=read();
assert.equal(Object.keys(samples).length,2);
assert.deepEqual(history.map(g=>g.weeks.length),[0,0,1,0,0,1]);
assert(history.every(g=>g.costs.every(x=>x.date>=g.start&&x.date<=g.end)));
assert.deepEqual(latest,original);
// 北京时间已跨日，前一晚 23:59 不充当当日 00:02 的读数。
const midnight={...latest,at:time('2026-12-28','00:02:00')};
for(const at of [time('2026-12-25','23:59:00'),time('2026-12-26','00:04:00')])
 run(goods('2026-12-14',day(at),at,99));
assert.deepEqual(Object.keys(s.productHistory(task,midnight,midnight.at).samples),['2026-12-26']);
const wed=goods('2026-12-14','2026-12-23',time('2026-12-23'),60);
wed.monday='2026-12-21';
wed.weeks[0].start=wed.monday;
wed.weeks[0].rows=[{productId:'169',c:68},{productId:'其他',c:99}];
run(wed);
assert.deepEqual(read().samples[wed.end].week,{start:wed.monday,rows:[{productId:'169',c:68}]});
const state={current:{k},revision:1},dashboard=require('./server.cjs').dashboard(s,state);
const now=Date.now;Date.now=()=>latest.at;
try{
const initial=dashboard({});
const card=initial.tasks.find(x=>x.t===t);
 assert(card.preview.html.includes('data-metric="c"'));
 assert(!card.history&&!card.goods.rows);
 s.sql('insert into options values(?,?)').run('product:'+k+':'+t,JSON.stringify({historyStart:'2026-09-01',targetRoi:0.8}));
 const configured=s.tasks().find(x=>x.t===t);
 assert.equal(configured.targetRoi,0.8);
 assert(s.productHistory(configured,latest,latest.at).history.some(g=>g.start==='2026-09-01'));
 const html=require('./panel.js')({...configured,goods:latest},k).html;
 assert(html.includes('目标 0.80')&&html.includes('全部历史'));
 const clip={productId:'169',videoId:'a',createTime:latest.at/1000,review:1,title:'<标题>'};
 const extra={...clip,productId:'另一商品',videoId:'b'};
 const eligible=[clip,extra,{...clip,videoId:'c'},{...clip,videoId:'d',review:2}];
 const reconciliation={productId:'169',start:latest.start,c:100,gmv:9900,sales:1,cDay:103,gmvDay:0,salesDay:0};
 s.sql('insert into archive values(?,?)').run('order-scope:'+k+':'+t+':'+latest.end,pack({checked:latest.at,eligible,reconciliation}));
 const {catalog}=s.productHistory(configured,latest,latest.at);
 assert.equal(catalog.videos.length,3);
 assert(!s.productHistory(configured,latest,latest.at-1).catalog);
 const goodsWithMix={...latest,orders:[{id:'plan',materials:[clip,extra]}]};
 const cardHtml=require('./panel.js')({...configured,historyStart:latest.start,goods:goodsWithMix,catalog},k,{key:'history'}).html;
 assert(cardHtml.includes('本户未投 1 条 · 待复核 1 条 · 历史混投 1 笔'));
 assert(cardHtml.includes('成交 ¥99.00（1 笔）')&&cardHtml.includes('消耗 ¥1.03'));
 assert(cardHtml.includes('&lt;标题&gt;')&&!cardHtml.includes('<标题>'));
 const detail={view:t,key:'custom',from:latest.end,to:latest.end,detail:'1',version:initial.version};
 assert.deepEqual(dashboard(detail).materials,latest.rows.slice(-1));
 state.revision++;
 s.sql('update tasks set name=? where t=?').run('改名',t);
 const patch=dashboard({since:initial.version}),full=dashboard({});
 assert.equal(patch.base,initial.version);
 assert.throws(()=>dashboard(detail),/已更新/);
 for(const name of ['accounts','tasks','orders','batches']){
  assert.deepEqual(patch[name].map(x=>typeof x==='number'?initial[name][x]:x),full[name]);
 }
}
finally{Date.now=now}
s.db.close();
console.log('商品历史覆盖、跨户与任务隔离、归档补缺、北京同期读数通过');
