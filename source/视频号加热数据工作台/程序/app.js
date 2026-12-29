'use strict';
const $=id=>document.getElementById(id);
let state,data,revision,dirty=false,tid,edit=null,loading=0,lastAccount,calendarDay;
function toast(t){$('toast').textContent=t;clearTimeout(tid);tid=setTimeout(()=>$('toast').textContent='',4200)}
async function api(url,post=false,body){
 if(!post&&typeof initialData!=='undefined'&&Object.hasOwn(initialData,url)){
  const value=initialData[url];delete initialData[url];return JSON.parse(value);
 }
 const r=await fetch('.'+url,post?{method:'POST',headers:{'X-Heat':'1'},body}:url==='/state'?{signal:AbortSignal.timeout(7000)}:{});
 if(r.status===401){location.replace('./');throw Error('请重新登录')}
 const x=await r.json();
 if(!r.ok)throw Error(x.error||'本机数据服务不可用');return x;
}
function options(id,items){
 const prev=$(id).value;
 $(id).replaceChildren(...items.map(([v,t])=>new Option(t,v)));
 if(items.some(([v])=>String(v)===prev))$(id).value=prev;
}
function refreshControls(){
 const s=state,live=s.current,canRead=!!live&&viewed===live.k;
 const locked=s.busy||s.checking||!canRead;
 for(const id of ['refresh','minutes','unit','start','save'])$(id).disabled=locked;
 $('refresh').textContent=s.busy&&canRead?'正在读取…':'手动刷新全部数据';
 $('start').hidden=s.running;
 $('stopFull').hidden=!s.running||!canRead;
 const msg=$('refreshStatus');
 msg.className=s.error&&canRead?'bad':'';
 const interval=s.minutes%60===0?s.minutes/60+' 小时':s.minutes+' 分钟';
 msg.textContent=!live?'请先登录并核验账户':!canRead?'当前查看历史账户，登录该户后可刷新':
  s.error|| (s.busy?s.info:s.checking?'正在核验账户…':s.running?'每 '+interval+' · 下次 '+hm(s.nextFull):'');
}
function status(s){
 if(state?.current?.k!==s.current?.k){dirty=false;$('save').hidden=true}
 const change=state?.busy!==s.busy||state?.checking!==s.checking;
 const setIntervalField=state?.current?.k!==s.current?.k||state?.minutes!==s.minutes;
 state=s;
 const progress=$('readProgress');
 progress.hidden=!s.busy&&!s.error;
 progress.textContent=s.busy?'后台采集中 · '+s.info+'　页面保留上次保存的数据':s.error||'';
 progress.classList.toggle('bad',!!s.error);
 const live=s.current,locked=s.busy||s.checking;
 $('verified').textContent=s.checking?'正在核验账户…':live?'已核验 '+stamp(live.checked):s.identityNote;
 $('identify').disabled=locked;
 $('controlAccount').textContent=live?'采集账户 · '+live.name+' · '+live.id+' · '+live.channel:'未核实登录账户，暂不能采集';
 $('taskHint').textContent=s.hold?'本户的任务自动更新已暂停，手动更新仍可用。':'只更新登录账户勾选的任务。切换账户后，原账户保留最后一次采集结果。';
 $('resume').hidden=!s.hold;
 if(change&&data)taskSettings();
 if(!dirty){
  if(!Array.from($('days').options).some(o=>+o.value===s.days))$('days').add(new Option('近 '+s.days+' 天',s.days));
  $('days').value=s.days;
  if(setIntervalField){
   const hours=s.minutes%60===0;
   $('unit').value=hours?'60':'1';
   $('minutes').max=hours?24:1440;
   $('minutes').value=hours?s.minutes/60:s.minutes;
  }
 }
 refreshControls();
 $('backfill').disabled=locked||!live;
 $('official').disabled=locked;
 $('pause').disabled=!s.running&&!s.busy&&!s.taskTimers&&(s.hold||!data?.tasks.some(t=>t.onLogin||t.enabled));
 $('msg').className=s.error?'bad':'';
 $('msg').textContent=[s.error,s.info,s.next?'下次 '+hm(s.next)+' · '+(s.running?'全户每 '+s.minutes+' 分钟　':'')+s.taskTimers+' 个定时任务':''].filter(Boolean).join('　');
}
let pending,stream,watchdog,pollTimer,retry;
async function sync(s){
 if(state?.serial>s.serial)return;
 const reading=state?.busy,today=stamp(Date.now()).slice(0,10);
 status(s);
 if(revision!==s.revision||today!==calendarDay){
  const key=s.revision+'-'+today;
  if(pending?.key!==key){
   const job={key};pending=job;
   job.done=load(s.revision).then(()=>{if(pending===job)calendarDay=today})
    .finally(()=>{if(pending===job)pending=null});
  }
  await pending.done;
 }
 if(reading&&!s.busy&&!s.error&&s.info?.includes('已保存')&&viewed===s.current?.k&&state.serial===s.serial){
  const alert=document.querySelector('#taskCards .warn [role=alert]');
  toast('数据已更新'+(alert?' · '+alert.textContent:''));
 }
}
function disconnected(){
 $('refreshStatus').textContent=$('msg').textContent='暂时无法同步，正在重连…';
}
async function poll(){
 clearTimeout(pollTimer);
 try{await sync(await api('/state'))}catch{if(!stream)disconnected()}
 if(!stream&&document.visibilityState!=='hidden')pollTimer=setTimeout(poll,state?.busy?1600:4500);
}
function stopStream(){
 clearTimeout(watchdog);clearTimeout(retry);clearTimeout(pollTimer);
 stream?.close();stream=null;
}
function connect(){
 stopStream();
 if(document.visibilityState==='hidden')return;
 if(!window.EventSource)return poll();
 if(!state&&typeof initialData!=='undefined')poll();
 const source=stream=new EventSource('./events');
 function fallback(){
  if(stream!==source)return;
  stopStream();poll();retry=setTimeout(connect,4000);
 }
 watchdog=setTimeout(fallback,3500);
 source.onerror=fallback;
 source.onmessage=e=>{
  if(stream!==source)return;
  clearTimeout(watchdog);
  watchdog=setTimeout(fallback,32000);
  try{sync(JSON.parse(e.data)).catch(fallback)}catch{fallback()}
 };
}
async function act(action){
 const q=new URLSearchParams({days:$('days').value});
 if(['start','settings'].includes(action)){
  if(!$('minutes').reportValidity())return;
  q.set('minutes',Number($('minutes').value)*Number($('unit').value));
 }
 if(['start','settings','refresh','stopFull'].includes(action)&&viewed!==state.current?.k)return toast('请先登录所查看的账户');
 if(state.current)q.set('k',state.current.k);
 if(action==='backfill'){
  if(!$('readFrom').value||!$('readTo').value)return toast('请填完整补采日期');
  q.set('start',$('readFrom').value);q.set('end',$('readTo').value);action='refresh';
 }
 try{
  if(action==='refresh'){
   $('refresh').disabled=$('backfill').disabled=true;
   $('refreshStatus').textContent='正在发送刷新请求…';
  }
  const s=await api('/'+action+'?'+q,true);
  if(['settings','start'].includes(action)){$('save').hidden=true;dirty=false}
  await sync(s);
 }catch(e){status(state);toast(e.message)}
}
function label(k){
 const a=data.accounts.find(x=>x.k===k);
 return a?a.name+' · '+(a.wx||'尾号 90001（旧档）'):'未知';
}
let viewed;
const chooser=$('accountSwitch'),choices=$('accountChoices'),insightDialog=$('insight');
function toggleChoices(open){
 choices.hidden=!open;chooser.setAttribute('aria-expanded',String(open));
}
function viewAccount(){
 const live=state.current?.k;
 const accounts=data.accounts.slice().sort((a,b)=>Number(b.k===live)-Number(a.k===live));
 const a=accounts.find(x=>x.k===(live&&live!==lastAccount?live:viewed))||accounts[0];
 lastAccount=live;
 if(viewed!==a?.k){
  if(insightDialog.open)insightDialog.close();
  toggleChoices(false);viewed=a?.k;
 }
 const row=x=>'<strong>'+esc(x.channel||'视频号未记录')+'</strong><span class="id">加热 ID '+esc(x.wx||'尾号 90001 · 待关联')+'</span><small>'+esc(x.name)+'</small>'+(x.k===live?'<span class="online">● 当前登录</span>':'<span>历史账户</span>');
 chooser.disabled=!a;
 if($('payments').open&&$('payments').dataset.k!==String(viewed))$('payments').close();
 paymentCounts();
 chooser.innerHTML=a?row(a):'暂无账户';
 choices.innerHTML=accounts.map(x=>'<button data-k="'+x.k+'" aria-pressed="'+(x.k===viewed)+'">'+row(x)+'</button>').join('');
 refreshControls();
 return a;
}
chooser.onclick=()=>toggleChoices(choices.hidden);
choices.onclick=e=>{
 const button=e.target.closest('button[data-k]');if(!button)return;
 if(insightDialog.open)insightDialog.close();
 viewed=Number(button.dataset.k);toggleChoices(false);chooser.focus();
 panel.draw();
};
document.addEventListener('click',e=>{if(!choices.hidden&&!$('accountPicker').contains(e.target))toggleChoices(false)});
$('accountPicker').onkeydown=e=>{if(e.key==='Escape'&&!choices.hidden){toggleChoices(false);chooser.focus()}};
$('accountPicker').onfocusout=e=>{if(e.relatedTarget&&!$('accountPicker').contains(e.relatedTarget))toggleChoices(false)};
$('closeInsight').onclick=()=>insightDialog.close();
insightDialog.onclick=e=>{if(e.target===insightDialog)insightDialog.close()};
insightDialog.addEventListener('close',()=>{$('insightBody').scrollTop=0});
async function load(rev){
 const account=state.current?.k,seq=++loading;
 const next=await api('/data?summary=1'+(data?.version?'&since='+encodeURIComponent(data.version):''));
 if(seq!==loading)return;
 if(next.base){
  if(next.base!==data.version)throw Error('数据已更新，请重试');
  for(const name of ['tasks','orders','accounts','batches']){
   const old=data[name];
   next[name]=next[name].map(x=>typeof x==='number'?old[x]:x);
  }
 }
 // 普通任务的素材在本机独立保存，商品任务已有按计划归集的挂载。
 for(const k of new Set(next.tasks.filter(t=>!t.productId).map(t=>t.k))){
  const orders=next.orders.filter(o=>o.k===k&&o.video&&o.taskIds.length);
  if(!orders.length)continue;
  if(orders.every(o=>o.materials))continue;
  const rows=await api('/data?videos=1&k='+k).catch(()=>{toast('本机视频明细读取失败，视频数暂缺');return []});
  const clips=Object.groupBy(rows,r=>r.id);
  for(const o of orders)o.materials=clips[o.id]||[];
 }
 if(seq!==loading)return;
 data=next;
 revision=next.revision??rev;
 options('taskAccount',data.accounts.map(a=>[a.k,(a.channel||a.name)+' · '+(a.wx||'尾号 90001（旧档）')]));
 if($('editor').hidden&&account&&account!==lastAccount)$('taskAccount').value=String(account);
 taskSettings();
 await panel.draw();
}
for(const id of ['days','minutes','unit'])$(id).oninput=()=>{
 if(id==='unit'){
  $('minutes').max=$('unit').value==='60'?24:1440;
  if(+$('minutes').value>+$('minutes').max)$('minutes').value=1;
 }
 dirty=true;$('save').hidden=false;
};
for(const id of ['refresh','backfill','pause','start','save','stopFull'])$(id).onclick=()=>act(id==='save'?'settings':id);

$('official').onclick=async()=>{
 try{await api('/official',true);toast('请在专用 Chrome 中扫码或切换登录')}catch(e){toast(e.message)}
};
function taskSettings(){
 const k=+$('taskAccount').value;
 $('create').disabled=!k;
 $('taskList').innerHTML=data.tasks.filter(t=>t.k===k).map(t=>{
  const auto=[t.onLogin?'登录时更新':'',t.enabled?'每 '+t.minutes+' 分钟':''].filter(Boolean).join(' · ')||'仅手动';
  return '<div class="row"><b>'+esc(t.name)+'</b><small>'+esc([t.author,t.goal,t.keyword].filter(Boolean).join(' · ')||'全户订单')+(t.productId?' 或目标商品 ID '+esc(t.productId)+'　本周和上周　':'　近 '+t.days+' 天　')+auto+'</small><button class="push" data-edit="'+t.t+'">编辑</button><button data-run="'+t.t+'" '+(k!==state.current?.k||state.busy||state.checking?'disabled':'')+'>更新此任务</button></div>';
 }).join('');
}
function openEditor(t){
 const form=$('editor');
 form.reset();
 for(const key of ['author','goal','keyword','days'])form.elements.namedItem(key).closest('label').hidden=!!t?.productId;
 form.querySelector('.notice').hidden=!!t?.productId;
 const k=+$('taskAccount').value;
 edit={k,t:t?.t};
 $('editing').textContent=(t?'编辑任务 · ':'新任务 · ')+label(k);
 if(t)for(const name of ['name','author','goal','keyword','days','minutes','onLogin','enabled']){
  const el=form.elements.namedItem(name);
  if(el.type==='checkbox')el.checked=!!t[name];else el.value=t[name];
 }
 $('taskAccount').disabled=true;form.hidden=false;
 form.elements.namedItem('name').focus();
}
function cancelEditor(){
 edit=null;$('taskAccount').disabled=false;$('editor').hidden=true;
}
$('taskAccount').onchange=taskSettings;
$('create').onclick=()=>openEditor();
$('cancel').onclick=cancelEditor;
$('taskList').onclick=async e=>{
 const v=e.target.dataset;
 if(v.edit)openEditor(data.tasks.find(t=>t.t===+v.edit));
 if(v.run)try{
  e.target.disabled=true;e.target.textContent='发送中…';
  await sync(await api('/runTask?t='+v.run,true));
 }catch(err){taskSettings();toast(err.message)}
};
$('editor').onsubmit=async e=>{
 e.preventDefault();
 if(!edit)return;
 const form=e.currentTarget,params=new URLSearchParams(new FormData(form));
 for(const key of ['onLogin','enabled'])params.set(key,form.elements.namedItem(key).checked?'1':'0');
 params.set('k',edit.k);if(edit.t)params.set('t',edit.t);
 const submit=form.querySelector('[type=submit]');
 submit.disabled=true;
 try{
  const s=await api('/task?'+params,true);
  cancelEditor();await sync(s);
  toast(s.hold?'任务已保存，自动更新处于暂停状态':'任务已保存');
 }catch(err){toast(err.message)}finally{submit.disabled=false}
};
$('identify').onclick=async()=>{
 $('identify').disabled=true;$('verified').textContent='正在后台核验…';
 try{
  const s=await api('/identify',true);await sync(s);
  toast(s.current?'已核验 '+s.current.channel+' · '+s.current.id:s.identityNote);
 }catch(e){toast(e.message)}finally{$('identify').disabled=false}
};
$('resume').onclick=()=>act('resume');

window.addEventListener('DOMContentLoaded',connect);
document.addEventListener('visibilitychange',connect);
window.addEventListener('pagehide',stopStream);
window.addEventListener('pageshow',e=>{if(e.persisted)connect()});
window.addEventListener('online',connect);
if(location.origin==='http://127.0.0.1:17863')setInterval(()=>{
 if(!$('payments').open&&document.visibilityState==='visible')paymentCounts();
},4500);

if(location.origin==='http://127.0.0.1:17863'){
 const box=$('lan'),toggle=$('lanToggle'),pwd=$('lanPwd'),form=$('lanForm'),statusText=$('lanStatus');
 box.hidden=false;
 const request=(action,password)=>api('/lan',true,JSON.stringify({action,password}));
 function hidePassword(){
  pwd.value='';pwd.type='password';$('lanShow').textContent='显示密码';
  form.hidden=true;form.reset();
 }
 async function update(action='status'){
  if(box.inert)return;
  box.inert=true;
  statusText.textContent='正在更新…';
  try{
   const s=await request(action,action==='password'?$('lanNew').value:undefined);
   $('lanUrl').value=s.url;$('lanIp').value=s.backup;
   statusText.textContent=s.ready?'已开启':s.enabled?'已启动，局域网暂不可用':'已关闭';
   statusText.classList.toggle('live',s.ready);
   toggle.disabled=false;toggle.dataset.action=s.enabled?'off':'on';
   toggle.textContent=s.enabled?'关闭分享':'开启分享';
   toggle.classList.toggle('primary',!s.enabled);
   if(action==='password'){hidePassword();toast('密码已更新，其他设备需重新登录')}
  }catch(e){statusText.textContent=e.message;statusText.classList.remove('live')}
  finally{box.inert=false}
 }
 $('settings').addEventListener('toggle',()=>{hidePassword();if($('settings').open)update()});
 $('lanCheck').onclick=()=>update();
 toggle.onclick=()=>update(toggle.dataset.action);
 $('lanShow').onclick=async()=>{
  if(pwd.value)return hidePassword();
  try{
   const s=await request('show');
   if($('settings').open){pwd.type='text';pwd.value=s.password;$('lanShow').textContent='隐藏密码'}
  }catch(e){toast(e.message)}
 };
 $('lanEdit').onclick=()=>{hidePassword();form.hidden=false;$('lanNew').focus()};
 $('lanCancel').onclick=hidePassword;
 form.onsubmit=e=>{e.preventDefault();update('password')};
 for(const button of box.querySelectorAll('[data-copy]'))button.onclick=async()=>{
  const id=button.dataset.copy;
  try{
   const value=id==='lanPwd'?(await request('show')).password:$(id).value;
   if(!value)return toast('暂无可复制的地址');
   await navigator.clipboard.writeText(value);toast(id==='lanPwd'?'密码已复制':'链接已复制');
  }catch{toast('复制失败，请手动复制')}
 };
}

async function openAudience(task,selection){
 const dialog=$('audience'),box=$('audContent');
 $('audTitle').textContent=task.name+' · 人群画像';
 $('audClose').onclick=()=>dialog.close();
 box.textContent='正在读取历史订单画像…';
 if(!dialog.open)dialog.showModal();
 const requestId=dialog.dataset.task=String(Number(dialog.dataset.task||0)+1);
 let all;
 try{all=await api('/audience?'+new URLSearchParams({k:task.k,t:task.t}))}
 catch(e){if(dialog.dataset.task===requestId)box.textContent=e.message;return}
 if(!dialog.open||dialog.dataset.task!==requestId)return;
 box.innerHTML='<div class="row"><label>开投月份<select id="audMonth"><option value="">全部历史</option></select></label><label><input type="checkbox" id="audPure">排除混投及挂载不明</label><button id="audReload" class="push">重读已存画像</button></div><select id="audOrder" aria-label="选择原单"></select><div id="audStats"></div>';
 $('audReload').onclick=()=>openAudience(task,{month:$('audMonth').value,pure:$('audPure').checked,id:$('audOrder').value});
 const hasProfile=o=>o.at&&(o.tags.length||[o.age,o.gender,o.region].some(x=>Object.keys(x).length));
 for(const month of new Set(all.map(o=>o.day.slice(0,7))))$('audMonth').add(new Option(month,month));
 function chart(title,rows,key){
  const interest=key==='tags',counts=new Map();
  let n=0,total=0,unmatched=0;
  for(const row of rows){
   const cells=interest?(row.tags||[]).map(tag=>[tag,1]):Object.entries(row[key]||{}).filter(([label,v])=>{
    if(key==='region'&&label==='未知或未匹配'){unmatched+=v;return false}
    return true;
   });
   if(!cells.length)continue;
   n++;
   for(const [name,value] of cells){counts.set(name,(counts.get(name)||0)+value);total+=value}
  }
  const base=interest?n:total;
  const entries=[...counts].sort((a,b)=>b[1]-a[1]);
  if(key==='age')entries.sort((a,b)=>(parseInt(a[0])||99)-(parseInt(b[0])||99));
  if(interest&&rows.length===1&&n)return '<section><h3>兴趣排行</h3><small>官网返回的单笔订单兴趣排名</small><ol>'+rows[0].tags.map(tag=>'<li>'+esc(tag)+'</li>').join('')+'</ol></section>';
  const bars=entries.map(([name,value])=>{
   const pct=(100*value/base).toFixed(2)+'%';
   return '<div class="audBar" title="'+num(value)+(interest?' 笔订单':' 条画像记录')+'"><span>'+esc(name)+'</span><i style="--v:'+pct+'"></i><b>'+pct+'</b></div>';
  });
  return '<section><h3>'+title+'</h3><small>'+n+' 笔有数据 · '+(interest?'进入单笔订单兴趣前十的频率，可重叠':num(total)+' 条画像记录')+(unmatched?' · 另有 '+num(unmatched)+' 条未匹配省份，不计入占比':'')+'</small>'+
   (bars.slice(0,10).join('')||'<p class="muted">暂无可用数据</p>')+(bars.length>10?'<details><summary>其余 '+(bars.length-10)+' 项</summary>'+bars.slice(10).join('')+'</details>':'')+'</section>';
 }
 function render(reset){
  const list=all.filter(o=>o.day.startsWith($('audMonth').value)&&(!$('audPure').checked||!o.mixed));
  if(reset){
   const select=$('audOrder');select.replaceChildren(new Option('全部关联订单（'+list.length+' 笔）',''));
   for(const o of list)select.add(new Option(o.day+' · '+o.name+' · '+o.id+' · '+o.status+(o.mixed?' · 混投或待核':'')+(!o.at?' · 待采集':!hasProfile(o)?' · 官网未提供画像':''),o.id));
  }
  const rows=list.filter(o=>!$('audOrder').value||o.id===$('audOrder').value);
  const have=rows.filter(hasProfile);
  const missing=rows.filter(o=>!o.at).length,empty=rows.length-have.length-missing;
  const latest=Math.max(0,...rows.map(o=>o.at||0));
  const stale=rows.filter(o=>o.at&&(o.spendAtRead!==o.spent||o.statusAtRead!==o.status)).length;
  $('audStats').innerHTML='<div class="audTotals">'+[['关联订单',rows.length],['有画像',have.length],['官网未提供',empty],['待采集',missing],['混投或挂载不明',rows.filter(o=>o.mixed).length]].map(([label,n])=>'<span>'+label+'<b>'+n+'</b></span>').join('')+'</div>'+
   '<p class="notice">'+(rows.length?rows.at(-1).day+' 至 '+rows[0].day+' 开投':'当前筛选下没有关联订单')+(stale?' · '+stale+' 笔为上次画像，等待更新':'')+(latest?' · 最近读取 '+stamp(latest):'')+'</p>'+
   '<p class="notice">官网整单观众画像，按完整订单号去重。性别、年龄和省份分别汇总各自的记录，跨订单观众可能重复。混投订单含其他商品的观众，无法单独归因。未返回数据不计入比例。</p>'+
   '<p class="notice">'+esc(state.audienceBusy?'后台正在补采，稍后可重读已存画像。':state.audienceError||'')+'</p>'+
   '<div class="audGrid">'+chart('性别',rows,'gender')+chart('年龄分布',rows,'age')+chart('兴趣排行',rows,'tags')+chart('地域分布 · 省级',rows,'region')+'</div>';
 }
 $('audMonth').onchange=$('audPure').onchange=()=>render(true);
 $('audOrder').onchange=()=>render(false);
 if(selection){$('audMonth').value=selection.month;$('audPure').checked=selection.pure}
 render(true);
 if(selection?.id){$('audOrder').value=selection.id;render(false)}
}

const payApi=params=>api('/payments?'+new URLSearchParams(params),true);
const accountPay=$('accountPay');
accountPay.onclick=()=>openPayments(data.accounts.find(a=>a.k===viewed));
async function paymentCounts(){
 const k=viewed;
 accountPay.hidden=location.origin!=='http://127.0.0.1:17863'||!k;
 if(accountPay.hidden)return;
 if(accountPay.dataset.k!==String(k)){
  accountPay.dataset.k=k;accountPay.textContent='支付';accountPay.classList.remove('due');
 }
 try{
  const list=await payApi({action:'counts'});
  if(k!==viewed)return;
  const n=list.find(r=>r.k===k)?.n;
  accountPay.textContent=n?'待支付 '+n:'支付';accountPay.classList.toggle('due',!!n);
 }catch{}
}
let paymentTimer;
function openPayments(account){
 const modal=$('payments'),out=$('payContent'),msg=$('payMsg'),refresh=$('payRefresh');
 const {k}=account;
 clearTimeout(paymentTimer);
 $('payTitle').textContent=(account.channel||account.name)+' · 账户支付';
 $('payClose').onclick=()=>modal.close();
 modal.onclose=()=>{clearTimeout(paymentTimer);paymentCounts()};
 modal.showModal();out.textContent='读取订单中…';msg.textContent='';
 modal.dataset.k=k;
 const generation=modal.dataset.generation=String(Number(modal.dataset.generation||0)+1);
 const current=()=>modal.open&&viewed===k&&generation===modal.dataset.generation;
 let busy=false;
 const line=r=>'<p>'+esc(r.name)+'　预算 '+money(r.budget)+(r.discount?'　抵扣 '+money(r.discount):'')+(r.paidAt?'　实付 ':r.status==='待支付'?'　应付 ':'　现金 ')+money(r.due)+(r.returned?'　已退 '+money(r.returned):'')+'<small>'+esc(r.id||'订单号待核')+' · '+esc(r.status)+(r.paidAt?' · '+esc(r.paidAt)+' 付款成功':'')+(r.returnedAt?' · '+esc(r.returnedAt)+' 退还成功':'')+' · 核对 '+stamp(r.checked)+'</small></p>';
 async function loadPay(action,ids){
  if(!current()||busy)return;
  busy=true;clearTimeout(paymentTimer);refresh.disabled=true;
  out.querySelectorAll('button').forEach(b=>b.disabled=true);
  msg.textContent=action==='qr'?'正在核验官网付款码…':action==='refresh'?'正在按订单号核对…':'';
  let next=false;
  try{
   const {rows,codes,groups,message,priority}=await payApi({k,action,ids:ids||''});
   if(!current())return;
   const pending=rows.filter(r=>r.status==='待支付'),done=rows.filter(r=>r.status!=='待支付');
   const confirmed=done.filter(r=>r.paidAt);
   const conflict=confirmed.filter(r=>r.status==='已支付 · 官网待同步');
   const cashInfo=confirmed.length?'<p>流水已核实 '+confirmed.length+' 笔　实付 '+money(sum(confirmed,'due'))+'　已退 '+money(sum(confirmed,'returned'))+'　净扣款 '+money(sum(confirmed,'due')-sum(confirmed,'returned'))+'</p>':'';
   const included=new Set([...codes.flatMap(c=>c.orderIds),...groups.flat()]);
   const items=ids=>pending.filter(r=>ids.includes(r.id));
   const tile=(ids,c)=>{
    const arr=items(ids),first=arr[0],name=c?.needsQuickPayConsent?'免验证首笔 · 微信扫码授权':first.discount?'优惠券 · 单独支付':ids.length>1?'现金合并支付':first.quick?'免验证首笔':'单笔支付';
    const code=c?'<img alt="微信官方付款码" src="'+esc(c.image)+'"><small>请核对微信显示的金额 · '+hm(c.expiresAt)+' 前有效</small>':'<button data-ids="'+esc(ids.join(','))+'">获取官方付款码</button>';
    return '<article><b>'+name+' · '+ids.length+' 笔 · '+money(sum(arr,'due'))+'</b>'+code+arr.map(line).join('')+'</article>';
   };
   next=pending.length>0&&state.current?.k===k;
   const waiting=pending.filter(r=>!included.has(r.id));
   const pause=priority?'先完成免验证首笔，确认后再处理其他订单。':'';
   msg.textContent=[!next&&pending.length?'请先登录对应的加热账号。':'',message,pause,conflict.length?'现金流水已确认扣款，订单页仍显示待支付。请勿重复付款。':''].filter(Boolean).join(' ');
   out.innerHTML='<p>加热 ID '+esc(account.wx||'待关联')+'　'+pending.length+' 笔待支付　合计 '+money(sum(pending,'due'))+'</p>'+cashInfo+
    (next?codes.map(c=>tile(c.orderIds,c)).join('')+groups.map(g=>tile(g)).join(''):'')+
    waiting.filter(r=>r.claimed).map(r=>'<article>回执待核，仅查询，不重复扣款'+line(r)+'</article>').join('')+
    (waiting.some(r=>!r.claimed)?'<details><summary>等待处理 · '+waiting.filter(r=>!r.claimed).length+' 笔</summary>'+waiting.filter(r=>!r.claimed).map(line).join('')+'</details>':'')+
    (!next?pending.filter(r=>included.has(r.id)).map(line).join(''):'')+
    done.filter(r=>r.returned||conflict.includes(r)).map(line).join('')+
    (done.length?'<details><summary>全部订单记录 · '+done.length+' 笔</summary>'+done.sort((a,b)=>a.name.slice(-2).localeCompare(b.name.slice(-2))).map(line).join('')+'</details>':'');
   for(const img of out.querySelectorAll('img')){const c=codes.find(c=>c.image===img.src);if(c)setTimeout(()=>{if(img.isConnected)img.replaceWith('付款码已到期，请重新获取')},Math.max(0,c.expiresAt-Date.now()))}
   paymentCounts();
  }catch(e){if(current()){msg.textContent=e.message;out.querySelectorAll('button').forEach(b=>b.disabled=false);next=action==='refresh'}}
  finally{busy=false;if(current()){refresh.disabled=false;if(next)paymentTimer=setTimeout(()=>loadPay(out.querySelector('img')?'view':'refresh'),out.querySelector('img')?3500:15000)}}
 }
 refresh.onclick=()=>loadPay('refresh');
 out.onclick=e=>{if(e.target.dataset.ids)loadPay('qr',e.target.dataset.ids)};
 loadPay('view');
}
