'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
process.chdir(__dirname);
const {domain}=require('./connect.cjs').parse(fs.readFileSync('site.json','utf8'));
const origin='https://'+domain;
async function check(){
 const {proof,port}=JSON.parse(fs.readFileSync('instance.json','utf8'));
 assert.ok(Number.isInteger(port)&&port>0&&port<=65535&&proof);
 const get=(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(10000),redirect:'manual'});
 const start=Date.now();
 const page=await get(origin+'/');
 assert.equal(page.status,200,'公网入口未就绪');
 assert.equal(page.headers.get('x-heat-instance'),proof,'入口与本机不匹配');
 assert.ok((await page.text()).includes('action=/login'),'未收到工作台登录页');
 const elapsed=Date.now()-start;
 for(const path of ['/state','/events']){
 const denied=await get(origin+path);
 assert.equal(denied.status,401,'未登录接口没有返回 401');
 assert.equal(denied.headers.get('x-heat-instance'),proof,'接口未连接本机');
 await denied.arrayBuffer();
 }
 // 自动验收密码仅提交给本机，公网登录由授权人员在手机上核对。
 const host='http://127.0.0.1:'+port;
 const login=await new Promise((resolve,reject)=>{
  const req=require('node:http').request(host+'/login',{method:'POST',headers:{host:domain,origin},timeout:5000},r=>{
   r.resume();resolve(r);
  });
  req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('本机超时')));
  req.end(new URLSearchParams({p:fs.readFileSync('访问密码.txt','utf8').trim()}).toString());
 });
 assert.equal(login.statusCode,303,'本机登录失败');
 const cookie=login.headers['set-cookie'][0].split(';')[0];
 await new Promise((resolve,reject)=>{
  const req=require('node:http').get(host+'/',{headers:{host:domain,cookie},timeout:12000},r=>{
   let page='';r.setEncoding('utf8');r.on('data',c=>page+=c);r.on('error',reject);
   r.on('end',()=>r.statusCode===200&&page.includes('const initialData=')?resolve():reject(new Error('本机首屏加载失败')));
  });
  req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('本机首屏超时')));
 });
 await new Promise((resolve,reject)=>{
  const req=require('node:http').get(host+'/events',{headers:{host:domain,cookie},timeout:5000},r=>{
   let buf='';r.setEncoding('utf8');r.on('error',reject);
   r.on('data',part=>{
    buf+=part;
    if(!buf.includes('\n\n'))return;
    try{
     assert.equal(r.statusCode,200);
     assert.ok(Number.isSafeInteger(JSON.parse(buf.split('\n')[0].slice(6)).serial));
     resolve();
    }catch{reject(new Error('实时推送内容异常'))}finally{r.destroy()}
   });
   r.on('end',()=>reject(new Error('实时推送未启动')));
  });
  req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('实时推送超时')));
 });
 console.log('已验证公网登录页、未登录拦截、本机登录、首屏及实时推送。登录页耗时 '+elapsed+' ms。');
 console.log('工作台网址 '+origin+'/');
 console.log('请用手机流量登录验收。密码在工作台 Mac 的 ~/.local/share/heat-share/aliyun/访问密码.txt ，请单独交付。');
}
(async()=>{
 for(let i=0;i<8;i++){
  try{await check();return}catch(e){
   if(i===7){console.error('未通过验收：'+e.message+'。请核对域名、证书、22443 端口和运行错误.log。');process.exitCode=1;return}
   await new Promise(ok=>setTimeout(ok,1500));
  }
 }
})();
