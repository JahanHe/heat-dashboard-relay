const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs');
const password=fs.readFileSync('访问密码.txt','utf8').trim();
if(password.length<20)throw Error('外网密码长度不足');
const sessions=new Map();
const lifetime=8*3600000;
const form=`<!doctype html><html lang="zh"><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>登录工作台</title><style>body{background:#f5f7fb;color:#172033;font:16px system-ui}form{max-width:320px;margin:15vh auto;padding:30px;background:white;border-radius:18px}input,button{box-sizing:border-box;width:100%;padding:13px;border:1px solid #ccd4df;border-radius:9px;font:inherit;margin:10px 0}button{background:#225ce1;color:white}</style><form method=post action=/login><h2>视频号加热 · 数据工作台</h2><label>访问密码<input type=password name=p required autocomplete=current-password></label><button>进入工作台</button></form>`;
let attempts=0;
setInterval(()=>attempts=0,60000).unref();
module.exports=function serve(upstream,remote){
 const base=remote.base||'/';
 const cookieName=remote.base?'__Secure-heat-fc':'__Host-heat';
 const sessionCookie=new RegExp('(?:^|; *)'+cookieName+'=([a-f0-9]{64})(?:;|$)');
 const loginForm=form.replace('action=/login','action='+base+'login');
 return http.createServer(async(req,res)=>{
 if(req.socket.localAddress!=='127.0.0.1'||req.socket.remoteAddress!=='127.0.0.1'||remote.origin!=='https://'+req.headers.host){
  res.writeHead(403);return res.end();
 }
 const send=(s,b='',type='text/plain')=>{res.writeHead(s,{'Content-Type':type+'; charset=utf-8'});res.end(b)};
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src data: 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('Referrer-Policy','same-origin');
 try{
  if(req.method==='GET'&&req.url==='/login'){res.setHeader('Location',base);return send(303)}
  if(req.method==='POST'&&req.headers.origin!==remote.origin)return send(403,'无法验证页面来源，请重新打开工作台首页登录。');
  if(req.method==='POST'&&req.url==='/login'){
   if(++attempts>40)return send(429,'请稍后再试');
   let body='';
   for await(const part of req){body+=part;if(body.length>1024)return send(400)}
   if(new URLSearchParams(body).get('p')!==password)return send(401,loginForm.replace('访问密码','密码错误，请重新输入'),'text/html');
   for(const [id,until] of sessions)if(until<=Date.now())sessions.delete(id);
   const id=crypto.randomBytes(32).toString('hex');
   sessions.set(id,Date.now()+lifetime);
   res.setHeader('Set-Cookie',cookieName+'='+id+'; HttpOnly; Secure; SameSite=Lax; Path='+base+'; Max-Age='+lifetime/1000);
   res.setHeader('Location',base);return send(303);
  }
  if(!['GET','POST'].includes(req.method))return send(405);
  const id=req.headers.cookie?.match(sessionCookie)?.[1];
  if(!(sessions.get(id)>Date.now()))return req.url==='/'?send(200,loginForm,'text/html'):send(401);
  if(!/^\/[a-zA-Z.]*([?].*)?$/.test(req.url))return send(400);
   const routes=req.method==='GET'?['/','/app.js','/panel.js','/state','/events','/data','/audience']:
    ['/refresh','/settings','/task','/runTask','/start','/stopFull','/resume','/pause','/identify','/official','/export'];
   if(!routes.includes(req.url.split('?')[0]))return send(403);
  if(req.url==='/')return await remote.home(req,res);
  const headers={'accept-encoding':req.headers['accept-encoding']||'identity'};
  if(req.method==='POST'){
   if(req.headers['x-heat']!=='1')return send(403);
   headers['x-heat']='1';
  }
  const proxy=http.request({hostname:'127.0.0.1',port:upstream,path:req.url,method:req.method,headers},r=>{
   if(r.headers['content-encoding'])res.setHeader('Content-Encoding',r.headers['content-encoding']);
   res.writeHead(r.statusCode,{'Content-Type':r.headers['content-type']||'application/octet-stream'});
   r.on('error',()=>res.destroy());
   r.pipe(res);
  });
  if(req.url.split('?')[0]==='/events'){
   res.setHeader('X-Accel-Buffering','no');
   res.setHeader('Cache-Control','private, no-store, no-transform');
   const until=sessions.get(id);
   const expiry=until&&setTimeout(()=>res.end(),Math.max(0,until-Date.now()));
   res.once('close',()=>{clearTimeout(expiry);proxy.destroy()});
  }
  proxy.on('error',()=>res.destroyed||res.headersSent?res.destroy():send(503,'本机工作台未启动'));
  req.on('error',()=>proxy.destroy());
  req.pipe(proxy);
 }catch{send(503,'工作台暂时离线')}
 });
}
