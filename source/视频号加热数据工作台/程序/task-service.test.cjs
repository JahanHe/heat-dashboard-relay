'use strict';
const assert=require('node:assert/strict');
const {mock}=require('node:test');
const {open,day}=require('./db.cjs');
const {service}=require('./server.cjs');

async function test(){
 const s=open(':memory:');s.backup=()=>{};
 const a={name:'同名企业',id:'10000000000000001',channel:'甲'},b={...a,id:'10000000000000002',channel:'乙'};
 const ka=s.identify(a),kb=s.identify(b);
 const login=s.setTask({k:ka,name:'预约',onLogin:1,goal:'直播预约',days:1});
 s.setTask({k:ka,name:'同一单',onLogin:1,author:'主播',keyword:'首场',days:1});
 const timed=s.setTask({k:ka,name:'涨粉',enabled:1,minutes:1,goal:'涨粉'});
 const other=s.setTask({k:kb,name:'预约',onLogin:1,goal:'直播预约'});
 let current=a,returned,calls=0,crossMidnight=false;
 const mockCollect=async({expected})=>{
  calls++;
  const order={id:'1798041600_1',day:day(),name:'首场',author:'主播',status:'加热中',goal:'直播预约',c:calls};
  if(crossMidnight)mock.timers.tick(2000);
  return {account:returned||expected,orders:[order,{...order,id:'1798041600_2',goal:'涨粉',name:'补充'}],at:Date.now(),source:'模拟'};
 };
 const {state,check,offline,action}=service(s,mockCollect,async()=>current);
 const done=()=>new Promise(setImmediate);
 const last=t=>s.tasks().find(r=>r.t===t).lastAt;
 const loginNow=async()=>{await check(true);await done()};
 mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 try{
  await loginNow();
  const first=last(login);
  assert(first);assert.deepEqual(s.tasks().map(r=>r.lastAt),[first,first,null,null]);
  assert.equal(s.read().length,1);assert.equal(s.read({id:'1798041600_1'}).length,1);
  await loginNow();assert.equal(calls,1);
  assert.throws(()=>action('runTask',{t:other}));
  action('pause');mock.timers.tick(120000);await done();assert.equal(calls,1);
  current=b;await loginNow();assert.equal(last(other),null);
  current=a;await loginNow();action('resume');
  mock.timers.tick(60000);await done();
  assert.equal(calls,2);assert.equal(last(timed),Date.now());assert.equal(last(login),first);
  current=b;await loginNow();assert.equal(calls,3);assert(last(other));
  assert.equal(s.read({k:ka}).length,2);assert.equal(s.read({k:kb}).length,1);
  mock.timers.tick(120000);await done();assert.equal(calls,3);
  const before=last(other);
  returned=a;action('runTask',{t:other});await done();
  assert.equal(last(other),before);assert.equal(state.current,null);
  assert.equal(s.read({k:kb})[0].c,3);
  returned=null;current=a;await loginNow();offline('退出');
  assert.deepEqual(s.read({k:ka,id:'1798041600_1'}).map(o=>o.c),[5,1]);
  mock.timers.tick(60000);await done();assert.equal(calls,5);
  mock.timers.setTime(Date.parse(day(Date.now()+86400000)+'T23:59:59+08:00'));
  crossMidnight=true;await loginNow();
  assert.equal(s.read({k:ka,id:'1798041600_1'})[0].c,6,'跨午夜不能丢掉按查询日返回的订单');
  console.log('多户切换、登录更新、定时与暂停、跨户拒写、重叠去重和离线历史验证通过');
 }finally{mock.timers.reset();s.db.close()}
}
test().catch(e=>{console.error(e);process.exitCode=1});
