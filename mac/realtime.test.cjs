'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{once}=require('node:events');
const source=path.resolve(__dirname,'../source/视频号加热数据工作台/程序');
const app=fs.existsSync(source)?source:path.join(os.homedir(),'Desktop/视频号加热数据工作台/程序');
const {serve}=require(app+'/server.cjs'),{open}=require(app+'/db.cjs');

test('双端推送、断线补读、增量更新、登录过期与权限隔离',{timeout:8000},async t=>{
 const db=open(':memory:');db.backup=()=>{};
 const cwd=process.cwd(),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'heat-live-'));
 const password=require('node:crypto').randomBytes(24).toString('hex');
 const who={name:'测试企业',id:'10000000000000001',channel:'测试'};
 let emit,finish,calls=0;
 const backend=serve(db,0,async({progress})=>{
  calls++;emit=progress;await new Promise(r=>finish=r);
  return {account:who,orders:[],at:Date.now(),source:'模拟'};
 },async()=>who);
 await once(backend,'listening');
 process.chdir(tmp);fs.writeFileSync('访问密码.txt',password);
 const remote={},proxy=require('./share.cjs')(backend.address().port,remote);
 t.after(()=>{
  for(const s of [proxy,backend]){s.close();s.closeAllConnections()}
  db.db.close();process.chdir(cwd);fs.rmSync(tmp,{recursive:true,force:true});
 });
 proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
 const host='127.0.0.1:'+proxy.address().port,origin=remote.origin='https://'+host;
 const headers={origin,'x-heat':'1'};
 const request=(url,body)=>fetch('http://'+host+url,{method:body==null?'GET':'POST',headers,body,redirect:'manual'});
 assert.equal((await request('/events')).status,401);
 const login=await request('/login','p='+password);
 assert.equal(login.status,303);
 headers.cookie=login.headers.get('set-cookie').split(';')[0];
 for(const url of ['/payments','/lan','/events'])assert.equal((await request(url,'')).status,403);
 assert.equal((await request('/identify','')).status,200);
 const summary=await (await request('/data?summary=1')).json();
 async function connect(){
  const r=await request('/events');assert.equal(r.status,200);
  assert.match(r.headers.get('content-type'),/^text\/event-stream/);
  const reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer='';
  return {close:()=>reader.cancel(),async next(){
   while(!buffer.includes('\n\n')){
    const part=await reader.read();assert.ok(!part.done);buffer+=part.value;
   }
   const i=buffer.indexOf('\n\n'),value=JSON.parse(buffer.slice(6,i));buffer=buffer.slice(i+2);
   return value;
  }};
 }
 const a=await connect(),b=await connect();
 const both=async()=>{const [x,y]=await Promise.all([a.next(),b.next()]);assert.deepEqual(x,y);return x};
 const start=await both();assert.equal(start.busy,false);
 const begun=performance.now();
 const ack=await (await request('/refresh','')).json();
 assert.equal(ack.busy,true);assert.deepEqual(await both(),ack);
 t.diagnostic('本机模拟，提交至两端收到开始状态 '+(performance.now()-begun).toFixed(1)+' ms');
 assert.equal((await request('/refresh','')).status,400);
 const times=[];
 for(let i=1;i<=30;i++){
  const before=performance.now();emit('读取 '+i);
  const s=await both();times.push(performance.now()-before);
  assert.equal(s.info,'读取 '+i);assert.equal(s.revision,start.revision);
 }
 t.diagnostic('30 次本机进度，双端接收 p95 '+times.sort((a,b)=>a-b)[28].toFixed(1)+' ms');
 await b.close();finish();
 const saved=await a.next();
 assert.equal(saved.busy,false);assert.match(saved.info,/已保存/);
 assert.ok(saved.revision>start.revision);assert.ok(saved.serial>ack.serial);
 const again=await connect();assert.deepEqual(await again.next(),saved);
 const delta=await (await request('/data?summary=1&since='+summary.version)).json();
 assert.equal(delta.base,summary.version);assert.equal(delta.revision,saved.revision);
 assert.equal(calls,1);
 await a.close();await again.close();
 t.mock.method(Date,'now',()=>Date.parse('2099-01-01'));
 assert.equal((await request('/events')).status,401);
});

test('页面首屏复用、事件乱序、版本去重和断线降级',async()=>{
 const handlers={},nodes={},calls=[];
 const addEventListener=(name,fn)=>handlers[name]=fn;
 const document={visibilityState:'visible',addEventListener,querySelector:()=>null,
  getElementById:id=>nodes[id]??={options:[],dataset:{},classList:{toggle(){},remove(){}},add(){},setAttribute(){},addEventListener(){},replaceChildren(){},querySelectorAll:()=>[]}};
 let stream;
 class EventSource{constructor(url){assert.equal(url,'./events');stream=this}close(){this.closed=true}}
 const state={serial:1,revision:10,days:1,minutes:30,busy:false,current:{k:1,checked:1}};
 const report={tasks:[{t:2,k:1,preview:{key:'a',pick:{key:'today'},html:'第一版'}}],accounts:[{k:1}],version:'v1',orders:[],batches:[],revision:10};
 const initialData={'/state':JSON.stringify(state),'/data?summary=1':JSON.stringify(report)};
 const ctx=require('node:vm').createContext({initialData,document,window:{addEventListener,EventSource},EventSource,
  location:{origin:'https://test.example'},Option:class{},ResizeObserver:class{observe(){}},AbortSignal,URLSearchParams,
  setTimeout(){},clearTimeout(){},fetch:async(url,options)=>{
   calls.push([url,options.method||'GET']);return {ok:true,json:async()=>url==='./state'?state:report};
  }});
 for(const file of ['app.js','panel.js'])require('node:vm').runInContext(fs.readFileSync(path.join(app,file),'utf8'),ctx);
 const wait=()=>new Promise(r=>setImmediate(r)),send=s=>stream.onmessage({data:JSON.stringify(s)});
 handlers.DOMContentLoaded();send(state);await wait();
 assert.equal(nodes.taskCards.innerHTML,'第一版');assert.deepEqual(calls,[]);
 send({...state,serial:2,busy:true,info:'正在读取'});send(state);
 assert.match(nodes.readProgress.textContent,/正在读取/);assert.deepEqual(calls,[]);
 Object.assign(state,{serial:3,revision:11,info:'已保存'});
 report.revision=11;report.version='v2';report.tasks[0].preview.html='第二版';
 send(state);send(state);await wait();
 assert.equal(nodes.taskCards.innerHTML,'第二版');
 assert.deepEqual(calls,[['./data?summary=1&since=v1','GET']]);
 stream.onerror();await wait();assert.equal(stream.closed,true);assert.deepEqual(calls[1],['./state','GET']);
 handlers.online();assert.ok(!stream.closed);send(state);await wait();
 assert.equal(calls.length,2);handlers.pagehide();
});
