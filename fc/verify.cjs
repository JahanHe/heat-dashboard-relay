'use strict';
const assert=require('node:assert/strict');
const {device,fingerprint}=require('./server.cjs');
async function verify(site){
 assert.ok(global.WebSocket,'验收机请使用 Node.js 24');
 assert.ok(/^https:\/\/[a-z0-9.-]+\/(?:[a-zA-Z0-9_-]+\/)?$/.test(site),'请填 HTTPS 入口，末尾保留 /');
 const get=path=>fetch(site+path,{signal:AbortSignal.timeout(15000),redirect:'manual'});
 const start=performance.now();
 const r=await get('_heat_ready');
 assert.equal(r.status,200,'请检查域名、Host 和 FC 路由');
 assert.deepEqual(await r.json(),{version:'heat-fc-v1',site,device:fingerprint(device)});
 console.log('站点、协议和设备公钥通过，首次请求 '+Math.round(performance.now()-start)+' ms');
 for(const path of ['state','events','data']){
  const r=await get(path);assert.equal(r.status,401,path+' 应拦截未登录请求');await r.text();
 }
 const post=await fetch(site+'_probe',{method:'POST',headers:{origin:new URL(site).origin,'x-heat':'1'},redirect:'manual',signal:AbortSignal.timeout(10000)});
 assert.equal(post.status,204,'POST 路由或 Origin 传递异常');
 await post.text();
 const probe=await get('_probe');
 assert.match(probe.headers.get('content-type')||'',/^text\/event-stream/);
 let result='',first;
 for await(const chunk of probe.body){
  result+=Buffer.from(chunk).toString();
  if(!first&&result.includes('start\n\n'))first=performance.now();
 }
 assert.equal(result,'data: start\n\ndata: end\n\n');
 assert.ok(performance.now()-first>400,'SSE 可能被代理整体缓冲，请检查 CDN 或网关');
 console.log('GET、POST、未登录拦截和 SSE 分段到达通过');
 await new Promise((resolve,reject)=>{
  const ws=new WebSocket(site.replace('https:','wss:')+'_mac');
  const timer=setTimeout(()=>{reject(Error('WSS 超时'));ws.close()},10000);
  ws.onmessage=e=>{
   try{
    const msg=JSON.parse(e.data);
    assert.equal(msg.site,site);assert.equal(msg.version,'heat-fc-v1');assert.match(msg.nonce,/^[\w-]{43}$/);
    resolve();
   }catch(err){reject(err)}finally{clearTimeout(timer);ws.close()}
  };
  ws.onclose=()=>{clearTimeout(timer);reject(Error('WSS 未收到配对请求'))};
  ws.onerror=()=>{clearTimeout(timer);reject(Error('WSS 握手失败，请检查 Upgrade 和自定义域名路由'))};
 });
 console.log('WSS 握手通过。再核实单实例上限和并发度后，交付 '+site);
}
verify(process.argv[2]).catch(e=>{console.error('未通过验收，'+e.message);process.exitCode=1});
