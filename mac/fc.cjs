'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),http=require('node:http');
const version='heat-fc-v1';
const random=()=>crypto.randomBytes(24).toString('base64url');
function address(value){
 const site=value.trim().replace(/\/?$/,'/');
 if(!/^https:\/\/([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,63}\/(?:[a-zA-Z0-9_-]+\/)?$/.test(site))throw Error('请提供完整的 HTTPS 工作台网址');
 return new URL(site).href;
}
async function pair(site,key){
 const get=url=>fetch(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
 const r=await get(site+'_heat_ready');
 if(!r.ok)throw Error('FC 尚未就绪');
 const ready=await r.json();
 const pub=crypto.createPublicKey(key).export({type:'spki',format:'der'});
 if(ready.version!==version||ready.site!==site||ready.device!==crypto.createHash('sha256').update(pub).digest('base64url'))throw Error('网址、版本或设备公钥不匹配');
 const state=await (await get('http://127.0.0.1:17863/state')).json();
 if(!Number.isSafeInteger(state.serial))throw Error('本机实时推送未启用');
 const file='fc-site.txt';
 if(fs.existsSync(file)&&fs.readFileSync(file,'utf8').trim()!==site)throw Error('已绑定其他站点，请先核实变更');
 fs.writeFileSync(file+'.new',site+'\n',{mode:0o600});
 fs.renameSync(file+'.new',file);
 console.log('FC 入口和设备公钥核对通过');
}
function link(site,key,port,dial=url=>new WebSocket(url)){
 let socket,retry,attempt=0,stopped=false;
 function open(){
  const ws=socket=dial(site.replace('https:','wss:')+'_mac');
  const active=new Map();
  let ready=false,last=Date.now(),signed=false;
  function send(m){
   if(ws.readyState!==1)return;
   if(ws.bufferedAmount>8388608)return ws.close();
   ws.send(JSON.stringify(m));
  }
  const heartbeat=setInterval(()=>{
   if(Date.now()-last>(ready?35000:15000))ws.close();
   else if(ready)send({ping:true});
  },10000);
  ws.onclose=()=>{
   clearInterval(heartbeat);
   for(const req of active.values())req.destroy();
   if(!stopped)retry=setTimeout(open,Math.min(10000,300*2**Math.min(6,attempt++))+Math.random()*250);
  };
  ws.onerror=()=>ws.close();
  ws.onmessage=({data})=>{
   try{
    const m=JSON.parse(data);
    if(!signed){
     if(m.site!==site||m.version!==version||!/^[\w-]{43}$/.test(m.nonce))return ws.close();
     const text=Buffer.from([version,site,m.nonce].join('\n'));
     signed=true;
     return send({signature:crypto.sign(null,text,key).toString('base64')});
    }
    last=Date.now();
    if(!ready){
     if(m.ready!==true)return ws.close();
     ready=true;attempt=0;return;
    }
    if(m.pong)return;
    if(m.cancel)return active.get(m.cancel)?.destroy();
    const {id,url,method}=m;
    if(!id||active.has(id)||!['GET','POST'].includes(method)||!/^\/[a-zA-Z.]*([?].*)?$/.test(url))return ws.close();
    if(active.size>=48)return send({id,error:true});
    const headers={host:new URL(site).host};
    if(m.origin)headers.origin=m.origin;
    if(m.cookie)headers.cookie=m.cookie;
    if(m.heat)headers['x-heat']=m.heat;
    if(m.encoding)headers['accept-encoding']=m.encoding;
    // 仅访问本进程的已鉴权工作台入口，云端不可选择目标主机或端口。
    const req=http.request({hostname:'127.0.0.1',port,path:url,method,headers},r=>{
     const allowed=['cache-control','content-security-policy','content-type','content-encoding','x-content-type-options','referrer-policy','location','set-cookie','vary','x-heat-instance'];
     send({id,status:r.statusCode,headers:Object.fromEntries(Object.entries(r.headers).filter(([k])=>allowed.includes(k)))});
     r.on('data',buf=>send({id,chunk:buf.toString('base64')}));
     r.on('end',()=>send({id,end:true}));
     r.on('error',()=>send({id,error:true}));
    });
    active.set(id,req);
    req.once('close',()=>active.delete(id));
    req.on('error',()=>send({id,error:true}));
    req.end(Buffer.from(m.body,'base64'));
   }catch{ws.close()}
  };
 }
 open();
 return ()=>{stopped=true;clearTimeout(retry);socket.close()};
}
module.exports={link,address};
if(require.main===module){
 process.umask(0o077);process.chdir(__dirname);
 if(!global.WebSocket)throw Error('需要 Node.js 22.4 或更高版本');
 const key=crypto.createPrivateKey(fs.readFileSync('fc-device.pem'));
 if(process.argv[2]){
  pair(address(process.argv[2]),key).catch(e=>{console.error(e.message);process.exitCode=1});
 }else{
  const site=address(fs.readFileSync('fc-site.txt','utf8'));
  const {origin,pathname:base}=new URL(site);
  if(!fs.existsSync('访问密码.txt'))fs.writeFileSync('访问密码.txt',random()+'\n',{flag:'wx',mode:0o600});
  const server=require('./share.cjs')(17863,{origin,base,home:require('./connect.cjs').home});
  server.listen(0,'127.0.0.1',()=>{
   const proof=random(),port=server.address().port;
   server.prependListener('request',(_req,res)=>res.setHeader('X-Heat-Instance',proof));
   fs.writeFileSync('instance.json',JSON.stringify({port,proof}),{mode:0o600});
   const stop=link(site,key,port);
   for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{stop();server.close();server.closeAllConnections()});
  });
 }
}
