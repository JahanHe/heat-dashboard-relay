'use strict';
const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs');
const {WebSocketServer}=require('ws');
const device=crypto.createPublicKey(fs.readFileSync(__dirname+'/device.pub'));
const fingerprint=key=>crypto.createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('base64url');
const version='heat-fc-v1';
const routes={
 GET:['/','/login','/state','/events','/data','/audience'],
 POST:['/login','/refresh','/settings','/task','/runTask','/start','/stopFull','/resume','/pause','/identify','/official','/export']
};
function create(site,key=device){
 const {host,pathname:base,origin}=new URL(site);
 if(!/^https:\/\/[a-z0-9.-]+\/(?:[a-zA-Z0-9_-]+\/)?$/.test(site)||site!==origin+base)throw Error('HEAT_URL 要填完整 HTTPS 网址并以 / 结尾');
 const pending=new Map(),sockets=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:512*1024});
 let mac;
 function fail(res,code){
  if(res.headersSent)return res.destroy();
  res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8'});
  res.end(code===503?'工作台正在连接，请稍后刷新。':code===504?'未收到回执，请先核对结果。':'请求未通过');
 }
 function drop(ws){
  if(mac!==ws)return;
  mac=null;
  for(const item of [...pending.values()])item.stop(503);
 }
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store, no-transform');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.headers.host!==host)return fail(res,421);
  if(base!=='/'&&req.url===base.slice(0,-1)&&req.method==='GET'){
   res.writeHead(308,{Location:base});return res.end();
  }
  if(!req.url.startsWith(base))return fail(res,404);
  const url=req.url.slice(base.length-1),route=url.split('?')[0],method=req.method;
  if(method==='GET'&&url==='/_heat_ready'){
   res.setHeader('Content-Type','application/json');
   return res.end(JSON.stringify({version,site,device:fingerprint(key)}));
  }
  if(method==='POST'&&url==='/_probe'){
   if(req.headers.origin!==origin||req.headers['x-heat']!=='1')return fail(res,403);
   res.writeHead(204);return res.end();
  }
  if(method==='GET'&&url==='/_probe'){
   res.writeHead(200,{'Content-Type':'text/event-stream','Transfer-Encoding':'chunked','X-Accel-Buffering':'no'});
   res.write('data: start\n\n');
   const timer=setTimeout(()=>res.end('data: end\n\n'),1000);
   return res.once('close',()=>clearTimeout(timer));
  }
  if(!routes[method]?.includes(route)||url.length>8192)return fail(res,403);
  const cookie=req.headers.cookie?.match(/(?:^|;\s*)(__Secure-heat-fc=[a-f0-9]{64})(?:;|$)/)?.[1];
  if(method==='POST'&&(req.headers.origin!==origin||route!=='/login'&&req.headers['x-heat']!=='1'))return fail(res,403);
  if(!cookie&&route!=='/'&&route!=='/login')return fail(res,401);
  const ws=mac;
  if(!ws||ws.readyState!==1)return fail(res,503);
  const limit=route==='/export'?32000000:route==='/login'?1024:0;
  const chunks=[];let size=0;
  try{
   for await(const part of req){size+=part.length;if(size>limit)return fail(res,413);chunks.push(part)}
  }catch{return fail(res,400)}
  if(res.destroyed||ws!==mac||ws.readyState!==1)return fail(res,503);
  if(pending.size>=48||ws.bufferedAmount>4194304)return fail(res,429);
  const id=crypto.randomUUID(),live=route==='/events';
  const timer=setTimeout(()=>stop(504),live?38000:90000);
  function stop(code){
   if(!pending.delete(id))return;
   clearTimeout(timer);
   if(code!==200&&ws.readyState===1)ws.send(JSON.stringify({cancel:id}));
   if(!res.destroyed)code===200?res.end():fail(res,code);
  }
  pending.set(id,{stop,res,timer,live});
  res.once('close',()=>stop(499));
  ws.send(JSON.stringify({id,method,url,cookie,origin:req.headers.origin,heat:req.headers['x-heat'],
   encoding:req.headers['accept-encoding'],body:Buffer.concat(chunks).toString('base64')}));
 });
 server.keepAliveTimeout=86400000;
 server.on('upgrade',(req,socket,head)=>{
  if(req.headers.host!==host||req.url!==base+'_mac'||req.headers.origin&&req.headers.origin!==origin||sockets.clients.size>=8)return socket.destroy();
  sockets.handleUpgrade(req,socket,head,ws=>{
   const nonce=crypto.randomBytes(32).toString('base64url');
   let authenticated=false;
   let deadline=setTimeout(()=>ws.terminate(),8000);
   ws.on('close',()=>{clearTimeout(deadline);drop(ws)});
   ws.on('error',()=>ws.terminate());
   ws.send(JSON.stringify({version,site,nonce}));
   ws.on('message',buf=>{
    try{
     const m=JSON.parse(buf);
     if(!authenticated){
      const text=Buffer.from([version,site,nonce].join('\n'));
      if(!crypto.verify(null,text,key,Buffer.from(m.signature,'base64')))return ws.close(1008);
      clearTimeout(deadline);authenticated=true;
      deadline=setTimeout(()=>ws.terminate(),35000);
      if(mac){const old=mac;drop(old);old.terminate()}
      mac=ws;return ws.send('{"ready":true}');
     }
     if(mac!==ws)return ws.terminate();
     deadline.refresh();
     if(m.ping)return ws.send('{"pong":true}');
     const item=pending.get(m.id);
     if(!item)return;
     const {res,stop,live,timer}=item;
     if(m.error)return stop(503);
     if(m.status){
      if(res.headersSent)return stop(502);
      if(live&&m.status===200)Object.assign(m.headers,{'transfer-encoding':'chunked','x-accel-buffering':'no'});
      res.writeHead(m.status,m.headers);
     }
     if(m.chunk){
      if(live)timer.refresh();
      if(res.writableLength>4194304)return stop(503);
      res.write(Buffer.from(m.chunk,'base64'));
     }
     if(m.end)stop(200);
    }catch{ws.terminate()}
   });
  });
 });
 return server;
}
module.exports={create,device,fingerprint};
if(require.main===module)create(process.env.HEAT_URL).listen(9000,'0.0.0.0');
