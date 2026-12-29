'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),zlib=require('node:zlib');
const token=()=>crypto.randomBytes(18).toString('base64url');
const local='http://127.0.0.1:17863';
async function read(path){
 const r=await fetch(local+path,{redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('工作台暂时不可用');
 return r.text();
}
// 一次传完首屏，后续刷新仍走原版接口。只在已验证登录的请求中执行。
async function home(req,res){
 const [html,app,panel,state,data]=await Promise.all(['/','/app.js','/panel.js','/state','/data?summary=1'].map(read));
 const nonce=token(),tag='<script nonce="'+nonce+'">';
 const seed=JSON.stringify({'/state':state,'/data?summary=1':data}).replaceAll('<','\\u003c');
 const start='const initialData='+seed+';\n';
 const source='<script src="/app.js"></script><script src="/panel.js"></script>';
 if(!html.includes(source)||!app.includes("typeof initialData")||/<\/script/i.test(app+panel))throw Error('页面版本不匹配');
 const page=html.replace(source,()=>tag+start+app+'\n</script>'+tag+panel+'\n</script>');
 res.setHeader('Content-Type','text/html; charset=utf-8');
 res.setHeader('Content-Security-Policy',res.getHeader('Content-Security-Policy')+"; script-src 'nonce-"+nonce+"'");
 res.setHeader('Vary','Accept-Encoding');
 const accepts=(req.headers['accept-encoding']||'').toLowerCase().split(',').map(v=>v.trim());
 const encode=accepts.includes('br')?'br':accepts.includes('gzip')?'gzip':null;
 if(!encode)return res.end(page);
 const bytes=encode==='br'
  ?await require('node:util').promisify(zlib.brotliCompress)(page,{params:{[zlib.constants.BROTLI_PARAM_QUALITY]:4}})
  :await require('node:util').promisify(zlib.gzip)(page,{level:4});
 res.setHeader('Content-Encoding',encode);res.end(bytes);
}
const {spawn}=require('node:child_process');
function domainName(name){
 if(typeof name!=='string'||name.length>253||!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name))throw Error('请只填完整子域名');
 return name;
}
function siteDomain(value){
 return domainName(value.trim().replace(/^https:\/\//i,'').replace(/\/$/,'').toLowerCase());
}
function parse(text){
 const {domain,hostKey}=JSON.parse(text);
 domainName(domain);
 if(typeof hostKey!=='string'||!/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/.test(hostKey))throw Error('服务器公钥格式错误');
 return {domain,hostKey};
}
function pairing(domain,body,client){
 const [version,hostKey,mac,...extra]=body.trim().split(/\r?\n/);
 if(version!=='heat-link-v2'||extra.length||!mac||mac!==client)throw Error('服务器与当前工作台不匹配，请检查域名、部署包及机器');
 return parse(JSON.stringify({domain,hostKey}));
}
async function pair(value){
 const domain=siteDomain(value);
 const origin='https://'+domain;
 const r=await fetch(origin+'/_heat_ready',{redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!r.ok)throw Error('域名或证书尚未配置好');
 const client=require('node:child_process').execFileSync('/usr/bin/ssh-keygen',['-lf','mac_key','-E','sha256'],{encoding:'utf8'}).split(/\s+/)[1];
 const settings=pairing(domain,await r.text(),client);
 const state=JSON.parse(await read('/state'));
 if(state.revision===undefined)throw Error('本机数据工作台未启动');
 if(fs.existsSync('site.json')){
  const old=parse(fs.readFileSync('site.json','utf8'));
  if(old.domain!==domain||old.hostKey!==settings.hostKey)throw Error('域名或服务器公钥已变化，核实身份后才能重新配对');
 }
 fs.writeFileSync('site.json.new',JSON.stringify(settings)+'\n',{mode:0o600});
 fs.renameSync('site.json.new','site.json');
 console.log('已核对证书、域名和工作台公钥');
}
function tunnel(domain,port){
 return spawn('/usr/bin/ssh',['-F','/dev/null','-N','-T','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','IdentityAgent=none',
  '-o','ExitOnForwardFailure=yes','-o','ServerAliveInterval=20','-o','ServerAliveCountMax=3','-o','ConnectTimeout=12',
  '-o','StrictHostKeyChecking=yes','-o','HostKeyAlias=heat-aliyun','-o','UpdateHostKeys=no','-o','GlobalKnownHostsFile=/dev/null',
  '-o','UserKnownHostsFile=./known_hosts','-i','./mac_key','-p','22443','-R','127.0.0.1:18764:127.0.0.1:'+port,'heat-link@'+domain],
  {stdio:['ignore','ignore','inherit']});
}
module.exports={home,parse,tunnel,pairing,siteDomain};
if(require.main===module){
 process.umask(0o077);
 process.chdir(__dirname);
 if(process.argv[2]){
  pair(process.argv[2]).catch(e=>{console.error(e.message,e.cause?.code||'');process.exitCode=1});
 }else{
  const {domain,hostKey}=parse(fs.readFileSync('site.json','utf8')),origin='https://'+domain;
  fs.writeFileSync('known_hosts','heat-aliyun '+hostKey+'\n',{mode:0o600});
  if(!fs.existsSync('访问密码.txt'))fs.writeFileSync('访问密码.txt',token()+'\n',{flag:'wx',mode:0o600});
  const server=require('./share.cjs')(17863,{origin,home});
  server.listen(0,'127.0.0.1',()=>{
   const proof=token();
   server.prependListener('request',(_req,res)=>res.setHeader('X-Heat-Instance',proof));
   fs.writeFileSync('instance.json',JSON.stringify({port:server.address().port,proof}),{mode:0o600});
   const child=tunnel(domain,server.address().port);
   for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{server.close();server.closeAllConnections();child.kill()});
   child.once('exit',()=>process.exit(1));
  });
 }
}
