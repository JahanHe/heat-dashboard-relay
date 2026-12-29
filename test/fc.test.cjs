'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const fs=require('node:fs'),os=require('node:os'),crypto=require('node:crypto'),{once}=require('node:events');
const {setTimeout:wait}=require('node:timers/promises');
const {create}=require('../fc/server.cjs'),{link,address}=require('../mac/fc.cjs');
const {serve}=require('../source/视频号加热数据工作台/程序/server.cjs');
const {open}=require('../source/视频号加热数据工作台/程序/db.cjs');
const origin='https://portal.example.com',site=origin+'/heat/';
test('FC 入口只接受 HTTPS 根地址或一级目录',()=>{
 assert.equal(address(site.slice(0,-1)),site);
 assert.equal(address(origin),origin+'/');
 for(const x of ['http://example.com','https://x@example.com','https://example.com/../','https://example.com/heat/?q=1','https://example.com/heat/sub'])assert.throws(()=>address(x));
});
test('FC 子路径端到端模拟，双端进度、身份校验、断线恢复和写入不重放',{timeout:15000},async t=>{
 const cwd=process.cwd(),tmp=fs.mkdtempSync(os.tmpdir()+'/fc-heat-'),password=crypto.randomBytes(24).toString('hex');
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519');
 const db=open(':memory:');db.backup=()=>{};
 const who={id:'10000000000000001',name:'模拟',channel:'测试'};
 let emit,finish,calls=0,stop,socket,leak=false;
 const backend=serve(db,0,async({progress})=>{
  calls++;emit=progress;await new Promise(r=>finish=r);
  return {account:who,orders:[],at:Date.now(),source:'模拟'};
 },async()=>who);
 await once(backend,'listening');
 process.chdir(tmp);fs.writeFileSync('访问密码.txt',password);
 const local=require('../mac/share.cjs')(backend.address().port,{origin,base:'/heat/',home:(_req,res)=>res.end('home')});
 local.prependListener('request',req=>{if(req.headers.cookie?.includes('mainuser'))leak=true});
 const edge=create(site,publicKey);
 // 模拟 FC 已终止 TLS 并把自定义域名原样交给 Web 函数。
 edge.prependListener('upgrade',(req,s)=>{socket=s;req.headers.host='portal.example.com'});
 edge.prependListener('request',req=>{req.headers.host='portal.example.com'});
 t.after(()=>{
  stop?.();socket?.destroy();
  for(const s of [edge,local,backend]){s.close();s.closeAllConnections()}
  db.db.close();process.chdir(cwd);fs.rmSync(tmp,{recursive:true,force:true});
 });
 for(const s of [edge,local]){s.listen(0,'127.0.0.1');await once(s,'listening')}
 const host='127.0.0.1:'+edge.address().port;
 const base='http://'+host+'/heat/';
 const request=(path,headers={},body)=>fetch(base+path,{method:body===undefined?'GET':'POST',headers,body,redirect:'manual',signal:AbortSignal.timeout(6000)});
 const dial=url=>{assert.equal(url,'wss://portal.example.com/heat/_mac');return new WebSocket('ws://'+host+'/heat/_mac')};
 const online=async()=>{
  for(let i=0;i<60;i++){
   const r=await request('');if(r.status===200)return r.text();await r.text();await wait(50);
  }
  assert.fail('Mac 未连接');
 };
 assert.equal((await request('')).status,503);
 assert.equal((await request('../data')).status,404);
 assert.equal((await request('events')).status,401);
 assert.equal((await (await request('_heat_ready')).json()).site,site);
 const bad=dial('wss://portal.example.com/heat/_mac');
 bad.onmessage=()=>bad.send('{"signature":"invalid"}');
 assert.equal((await new Promise(ok=>bad.onclose=ok)).code,1008);
 assert.equal((await request('')).status,503);
 stop=link(site,privateKey,local.address().port,dial);
 assert.match(await online(),/action=\/heat\/login/);
 assert.equal((await request('login',{origin:'https://other.example'},'p='+password)).status,403);
 const login=await request('login',{origin},'p='+password);
 assert.equal(login.status,303);assert.equal(login.headers.get('location'),'/heat/');
 const cookie=login.headers.get('set-cookie');assert.match(cookie,/^__Secure-heat-fc=.*HttpOnly; Secure; SameSite=Lax; Path=\/heat\/;/);
 const headers={cookie:'mainuser=ignore; '+cookie.split(';')[0],origin,'x-heat':'1'};
 assert.equal(await (await request('',headers)).text(),'home');
 for(const path of ['payments','lan','_mac','notAllowed'])assert.equal((await request(path,headers,'')).status,403);
 assert.equal((await request('identify',headers,'')).status,200);
 const subscribe=async()=>{
  const r=await request('events',headers);
  assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/^text\/event-stream/);
  const reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf='';
  return {close:()=>reader.cancel().catch(()=>{}),async next(){
   while(!buf.includes('\n\n')){const part=await reader.read();assert.ok(!part.done);buf+=part.value}
   const i=buf.indexOf('\n\n'),s=JSON.parse(buf.slice(6,i));buf=buf.slice(i+2);return s;
  }};
 };
 const a=await subscribe(),b=await subscribe();
 async function both(){const [x,y]=await Promise.all([a.next(),b.next()]);assert.deepEqual(x,y);return x}
 const before=await both();
 const started=performance.now();
 const ack=await (await request('refresh',headers,'')).json();
 assert.ok(ack.busy);assert.deepEqual(await both(),ack);
 t.diagnostic('本机 FC 模拟入口，刷新到双端收到开始状态 '+(performance.now()-started).toFixed(1)+' ms');
 const times=[];
 for(let i=0;i<30;i++){
  const at=performance.now();emit('进度 '+i);assert.equal((await both()).info,'进度 '+i);times.push(performance.now()-at);
 }
 t.diagnostic('30 次进度双端接收 p95 '+times.sort((a,b)=>a-b)[28].toFixed(1)+' ms');
 socket.destroy();await wait(60);finish();
 await online();await a.close();await b.close();
 const again=await subscribe(),saved=await again.next();
 assert.ok(!saved.busy&&saved.revision>before.revision);assert.match(saved.info,/已保存/);
 assert.equal(calls,1);assert.equal(leak,false);await again.close();
});
