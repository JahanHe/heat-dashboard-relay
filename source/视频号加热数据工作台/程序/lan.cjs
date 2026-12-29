'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const dir=path.join(os.homedir(),'.local/share/heat-share'),file=path.join(dir,'访问密码.txt');
let changing=false;
async function status(){
 const ip=os.networkInterfaces().en0?.find(i=>i.family==='IPv4'&&/^192[.]168[.]1[.]/.test(i.address))?.address;
 const backup=ip?'http://'+ip+':17864/':'';
 const enabled=await exec('/bin/launchctl',['list','local.heat.lan']).then(r=>r.stdout.includes('"PID"'),()=>false);
 const ready=enabled&&backup&&await fetch(backup,{signal:AbortSignal.timeout(1200),redirect:'error'}).then(r=>r.text()).then(s=>s.includes('action=/login'),()=>false);
 return {enabled,ready:!!ready,url:'http://heat-mac.local:17864/',backup};
}
module.exports=async function lan(req){
 let body='';
 for await(const part of req){body+=part;if(body.length>1024)throw Error('请求过长')}
 const {action,password}=JSON.parse(body);
 if(action==='status')return status();
 if(action==='show')return {password:fs.readFileSync(file,'utf8').trim()};
 if(changing)throw Error('分享设置正在更新，请稍后再试');
 changing=true;
 try{
  const {enabled}=await status();
  const toggle=async on=>{
   try{await exec(path.join(dir,on?'开启分享.command':'关闭分享.command'),[],{timeout:6000})}
   catch{throw Error('切换分享失败，请刷新状态后重试')}
  };
  if(action==='password'){
   if(typeof password!=='string'||!/^\S{8,64}$/u.test(password))throw Error('密码需为 8 至 64 个字符，不能包含空格');
   fs.writeFileSync(file+'.new',password+'\n',{mode:0o600});
   if(enabled)await toggle(false);
   fs.rmSync(path.join(dir,'登录密钥'),{force:true});
   fs.renameSync(file+'.new',file);
   if(enabled)await toggle(true);
  }else if(action==='on'||action==='off'){
   if(enabled!==(action==='on'))await toggle(!enabled);
  }else throw Error('未知分享操作');
  const result=await status();
  if(result.enabled!==(action==='password'?enabled:action==='on'))throw Error('分享状态异常，请重新检查');
  return result;
 }finally{changing=false}
};
