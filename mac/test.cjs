'use strict';
const {parse,home,pairing,siteDomain}=require('./connect.cjs');
const fs=require('node:fs'),os=require('node:os'),http=require('node:http'),vm=require('node:vm'),assert=require('node:assert/strict'),{once}=require('node:events');
const {test}=require('node:test');
test('校验配对域名、主机公钥和非法输入',()=>{
 const hostKey=fs.readFileSync(fs.existsSync(__dirname+'/mac_key.pub')?__dirname+'/mac_key.pub':__dirname+'/../server/mac.pub','utf8').split(' ').slice(0,2).join(' ');
 assert.equal(siteDomain(' https://Heat.example.com/ '),'heat.example.com');
 assert.equal(siteDomain('heat.example.com'),'heat.example.com');
 for(const bad of ['http://heat.example.com','https://x@heat.example.com','https://heat.example.com/admin','https://heat.example.com?x=1'])assert.throws(()=>siteDomain(bad));
 const check=(domain,key=hostKey)=>parse(JSON.stringify({domain,hostKey:key}));
 const body=['heat-link-v2',hostKey,'client-id'].join('\n');
 assert.equal(pairing('heat.example.com',body,'client-id').hostKey,hostKey);
 assert.throws(()=>pairing('heat.example.com',body,'other'));
 assert.throws(()=>pairing('heat.example.com',body+'\nmore','client-id'));
 assert.equal(check('heat.example.com').domain,'heat.example.com');
 for(const name of ['heat','foo/bar','-V','x.com\nbad','a..b','127.0.0.1','https://x.com','@evil.com'])assert.throws(()=>check(name));
 assert.throws(()=>check('heat.example.com',hostKey+'\nextra'));
});
test('外网登录、首屏、模拟业务写入、隔离和过期',async t=>{
 const cwd=process.cwd(),tmp=fs.mkdtempSync(os.tmpdir()+'/heat-test-');
 process.chdir(tmp);t.after(()=>{process.chdir(cwd);fs.rmSync(tmp,{recursive:true})});
 const password=require('node:crypto').randomBytes(18).toString('base64url');
 fs.writeFileSync('访问密码.txt',password);
 const mock=http.createServer(async(req,res)=>{let b='';for await(const c of req)b+=c;res.end([req.url,req.headers['x-heat'],b].join('|'))});
 const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');t.after(()=>s.close());return s.address().port};
 const remote={origin:'https://invalid.example',home};
 const port=await listen(require('./share.cjs')(await listen(mock),remote));
 const base='http://127.0.0.1:'+port,origin='https://127.0.0.1:'+port;
 const get=async(path,code,headers={},body)=>{
  const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers,body,redirect:'manual'});
  assert.equal(r.status,code,path);return r
 };
 await get('/',403);remote.origin=origin;
 await get('/state',401);await get('/login',401,{origin},'p=wrong');
 const logged=await get('/login',303,{origin},'p='+password);
 const c=logged.headers.get('set-cookie');assert.match(c,/HttpOnly; Secure; SameSite=Lax/);
 const headers={origin,cookie:c.split(';')[0],'x-heat':'1'};
 if(process.env.CHECK_LOCAL==='1'){
  const page=await get('/',200,headers),html=await page.text();
  const scripts=[...html.matchAll(/<script nonce="([^"]+)">([\s\S]*?)<\/script>/g)];assert.equal(scripts.length,2);
  for(const [,nonce,s] of scripts){assert.ok(page.headers.get('content-security-policy').includes(nonce));new vm.Script(s)}
  const env=vm.runInNewContext(scripts[0][2].split('\n')[0]+'initialData');
  assert.ok(Array.isArray(JSON.parse(env['/data?summary=1']).tasks));
  assert.ok(JSON.parse(env['/state']).revision!==undefined);
 }
 for(const path of ['/settings','/task','/runTask','/export','/start','/refresh','/pause','/resume','/stopFull','/identify','/official']){
  assert.equal(await (await get(path,200,headers,'abc')).text(),path+'|1|abc');
 }
 await get('/settings',403,{...headers,origin:'https://other.invalid'},'');
 await get('/task',403,{origin,cookie:headers.cookie},'');
 for(const path of ['/lan','/payments','/../lan','/anything'])await get(path,403,headers,'');
 t.mock.method(Date,'now',()=>Date.parse('2099-01-01'));await get('/state',401,headers);
});
