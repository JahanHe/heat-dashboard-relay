'use strict';
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const num=n=>n==null?'—':n.toLocaleString('zh-CN');
const money=n=>n==null?'—':'¥'+(n/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const stamp=t=>new Date(t+28800000).toISOString().slice(0,19).replace('T',' ');
const hm=t=>stamp(t).slice(11,19);
const sum=(a,key)=>a.reduce((s,o)=>s+(o[key]??0),0);
const panel=(()=>{
 const date=ms=>stamp(ms).slice(0,10);
 const add=(d,n)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
 const md=d=>d.slice(5).replace('-','/');
 const periods={today:'今天',yesterday:'昨天',week:'本周',last:'上周',month:'本月',prevMonth:'上月',history:'全部历史',custom:'自选日期'};
 const chosen=new Map(),shared=new Map();
 let focus,exportRows;
 const columns={c:'消耗',gmv:'成交金额',roi:'ROI',clicks:'商品点击数',cpm:'千次播放成本',netGmv:'净成交金额',netRoi:'净 ROI',p:'播放量',ctr:'商品点击率',imps:'商品曝光数',r:'直播预约',cost:'预约成本',sales:'成交笔数',netSales:'净成交笔数'};
 const main=['c','gmv','roi','p','cpm','ctr'];
 const group=(rows,key)=>Object.values(Object.groupBy(rows,key));
 const first=d=>d.slice(0,8)+'01';
 function range(key,today){
  if(key==='month')return [first(today),today];
  if(key==='prevMonth'){
   const end=add(first(today),-1);
   return [first(end),end];
  }
  const mon=add(today,-((new Date(today).getUTCDay()+6)%7));
  if(key==='last')return [add(mon,-7),add(mon,-1)];
  if(key==='week')return [mon,today];
  const d=key==='yesterday'?add(today,-1):today;
  return [d,d];
 }
 function total(rows){
  const z={};
  for(const k of ['c','p','sales','gmv','netSales','netGmv','imps','clicks'])z[k]=rows.every(x=>Number.isFinite(x[k]))?sum(rows,k):null;
  const ratio=(n,d,scale=1)=>d>0&&n!=null?n*scale/d:null;
  z.roi=ratio(z.gmv,z.c);z.netRoi=ratio(z.netGmv,z.c);z.ctr=ratio(z.clicks,z.imps,100);
  z.cpm=ratio(z.c,z.p,1000);
  const reserve=rows.filter(o=>o.goal==='直播预约'&&o.r!=null);
  z.r=reserve.length?sum(reserve,'r'):null;
  z.cost=ratio(sum(reserve,'c'),z.r);
  return z;
 }
 function fmt(k,n){
  if(n==null)return '—';
  if(['c','gmv','netGmv','cpm','cost'].includes(k))return money(n);
  if(k==='ctr')return n.toFixed(2)+'%';
  return ['roi','netRoi'].includes(k)?n.toFixed(2):num(n);
 }
 function allocate(rows,charges){
  const totals=new Map();
  for(const r of charges)totals.set(r.id,(totals.get(r.id)||0)+r.c);
  const result=[];
  for(const list of group(rows,x=>x.id)){
   const cost=totals.get(list[0].id)??sum(list,'c'),plays=sum(list,'p');
   for(const x of list)result.push({...x,c:plays?cost*x.p/plays:0});
   if(!plays&&cost)result.push({id:list[0].id,videoId:'',author:'未分摊',title:'没有播放记录',c:cost,p:0,sales:0,gmv:0,netSales:0,netGmv:0,clicks:0,imps:0});
  }
  return result;
 }
 const matches=(task,v)=>task.productId.split(',').includes(v.productId);
 function activity(t,a,g,list,at,live){
  if(!g&&(t.productId||!list.length&&!t.lastAt))return '<span class="light">待采集</span>';
  const plans=g?g.orders:list;
  // 按完整计划编号取最近状态。混投的计划只统计本商品挂载，保留零播放视频。
  const fallback=g&&plans.some(o=>!o.materials?.length)?Object.groupBy(g.rows,r=>r.id):{};
  const clipsOf=o=>o.materials?.length?o.materials:fallback[o.id]||[];
  const belongs=v=>!g||matches(t,v);
  const active=plans.filter(o=>o.status==='加热中'&&(g?clipsOf(o).some(belongs):!t.lastAt||o.at>=t.lastAt));
  const goals=group(active,o=>o.goal?.trim()||'');
  const names=goals.map(rows=>esc(rows[0].goal?.trim()||'类型待核')+' × '+rows.length).join('　');
  const types=goals.every(rows=>rows[0].goal?.trim())?goals.length:'—';
  const history=a.k!==live||at&&date(at)!==date(Date.now());
  const light=history?'past':active.length?'on':'';
  const status=(history?'上次 ':'')+active.length+' 条计划在投';
  function links(orders){
   const authors=new Set(),videos=new Set();
   for(const o of orders){
    const clips=clipsOf(o);
    for(const v of clips){
     if(!belongs(v))continue;
     if(v.videoId)videos.add(v.videoId);
     if(v.author?.trim()&&v.author!=='多个视频号')authors.add(v.author.trim());
    }
    if(!g&&!clips.length&&o.author?.trim()&&o.author!=='多个视频号')authors.add(o.author.trim());
   }
   const count=n=>orders.length&&!n?'—':num(n);
   return `<span><b>${count(authors.size)}</b> 位作者</span><span><b>${count(videos.size)}</b> 条视频</span>`;
  }
  return `<details class="activity"><summary><span class="light ${light}">${status}</span><span><b>${types}</b> 种类型</span>${links(active)}</summary>
   <div><span class="compactCount">${types} 种类型　${links(active)}<br></span>${names?'在投目标　'+names+'<br>':''}${g?md(g.start)+' – '+md(g.end)+' 商品关联':'任务关联'}　${links(plans)}<br>按最近一次采集统计，视频已去重${at?' · '+stamp(at).slice(5,16):''}</div></details>`;
 }
 function previous(key,from,to){
  if(key==='week')return [add(from,-7),add(to,-7),'上周同期'];
  if(key==='month'||key==='prevMonth'){
   const last=add(from,-1),start=first(last);
   return [start,key==='month'?add(start,Math.min(+last.slice(-2),+to.slice(-2))-1):last,key==='month'?'上月同期':'上上月'];
  }
  const n=1+(Date.parse(to)-Date.parse(from))/86400000;
  return [add(from,-n),add(from,-1),({today:'昨日同期',yesterday:'前天',last:'上上周'})[key]||'前 '+n+' 天'];
 }
 const span=(f,t)=>f===t?md(f):md(f)+' – '+md(t);
 function model(t,a,live,period){
  const g=t.goods,key=String(t.t||'account'+a.k);
  const reports=g?[g,...(t.history||[])]:[];
  const list=t.productId?reports.flatMap(r=>r.rows):data.orders.filter(o=>o.k===a.k&&(!t.t||o.taskIds.includes(t.t)));
  const days=g?reports.map(r=>r.start).sort():list.map(x=>x.day).sort();
  const start=days[0],end=g?.end||days.at(-1),today=date(Date.now());
  const at=g?.at||t.lastAt||(!g&&data.batches.find(b=>b.k===a.k)?.at);
  const pick=period||chosen.get(key)||shared.get(a.k)||(end&&end!==today?{key:'custom',from:g?g.monday||g.start:start,to:end}:{key:'today'});
  const [from,to]=pick.key==='custom'?[pick.from,pick.to]:pick.key==='history'?[t.historyStart||start||today,end||today]:range(pick.key,today);
  let [prior,last,label]=previous(pick.key,from,to);
  const partial=at&&to===date(at);
  const sample=partial&&t.samples?.[last];
  const fallback=partial&&!sample;
  if(fallback){
   last=add(from,-1);
   label=({today:'昨日全天',week:'上周整周',month:'上月全月'})[pick.key]||label+'全段';
  }
  function select(f,l,cut){
   const during=x=>(x.date||x.day)>=f&&(x.date||x.day)<=l;
   if(!g){
    const rows=list.filter(during);
    return {rows,materials:rows,available:!!rows.length};
   }
   if(cut?.week?.start===f)return {available:true,rows:cut.week.rows};
   for(let d=f;d<=l;d=add(d,1)){
    if(cut&&d===l)break;
    if(!reports.some(r=>r.start<=d&&d<=r.end))return {available:false,missing:d,rows:[],materials:[]};
   }
   const week=!cut&&reports.flatMap(r=>r.weeks||[]).find(w=>w.start===f&&w.end===l);
   const materials=cut?list.filter(x=>x.date>=f&&x.date<l).concat(cut.rows):week?.rows||list.filter(during);
   const rows=materials.filter(x=>matches(t,x));
   return {available:true,materials,rows,week};
  }
  const current=select(from,to),before=select(prior,last,sample);
  const reason=!current.available?'当期缺少完整数据':!before.available?'缺少 '+(before.missing?md(before.missing):span(prior,last))+' 的完整数据':'';
  const priorTotal=reason?{}:total(before.rows);
  const keys=t.productId?main:['c','p','cpm',...(list.some(o=>o.goal==='直播预约')?['r','cost']:[])];
  const sources=reports.filter(r=>r.start<=to&&r.end>=from);
  const selectedIds=new Set(current.materials.map(r=>r.id));
  const source=!g||!current.available||from>=g.start&&to<=g.end?g:{
   ...g,start:from,end:to,rows:list.filter(x=>x.date>=from&&x.date<=to),
   costs:sources.flatMap(r=>r.costs||[]).filter(x=>x.date>=from&&x.date<=to),
   weeks:current.week?[current.week]:[],
   orders:[...new Map(sources.flatMap(r=>r.orders).filter(o=>selectedIds.has(o.id)||o.day>=from&&o.day<=to).reverse().map(o=>[o.id,o])).values()]
  };
  const comparison={prior,last,label,fallback,reason,priorTotal,time:partial?hm(at).slice(0,5):'',prevTime:sample?hm(sample.at).slice(0,5):''};
  const updated=current.available&&sources.length&&!sources.includes(g)?Math.max(...sources.map(r=>r.at||at)):at;
  return {t,a,g:source,at:updated,key,activity:activity(t,a,g,list,at,live),...current,comparison,start,end,pick,from,to,keys,label:span(from,to)};
 }
 function change(k,value,m){
  const prev=m.comparison.priorTotal[k];
  if(value==null||prev==null)return {text:'暂无对比',tone:'',diff:'—'};
  const d=value-prev,up=d>0;
  const rate=prev?Math.abs(d*100/prev):null;
  const text=!d?'持平':(up?'↑ ':'↓ ')+(rate==null?'新增':rate<.05?'不足 0.1%':rate.toFixed(1)+'%');
  const neutral=k==='c'||(m.comparison.fallback&&['gmv','p','r'].includes(k));
  const tone=!d||neutral?'neutral':up!==['cpm','cost'].includes(k)?'good':'badTrend';
  const diff=(d?(up?'+':'−'):'')+(k==='ctr'?Math.abs(d).toFixed(2)+' 个百分点':fmt(k,Math.abs(d)));
  return {text,tone,diff};
 }
 function compareBox(m,k,value){
  const {prior,last,time,prevTime,reason,priorTotal,label,fallback}=m.comparison;
  const {text,tone,diff}=change(k,value,m);
  const cell=(label,v,style='')=>`<div><small>${label}</small><strong class="${style}">${v}</strong></div>`;
  const dates=(from,to,time)=>from+(from===to?'':' 至 '+to)+(time?' '+time:'');
  const note=reason||[fallback?'没有同一时刻的记录，当期截至 '+time+'，对比'+label+'。':prevTime?'按北京时间取前后 5 分钟内最近的一次记录。':'',
    text==='暂无对比'?'该指标缺少有效数值或分母为零。':''].join('');
  return '<div class="comparison">'+cell('当期 · '+dates(m.from,m.to,time),fmt(k,value))+cell('上期 · '+dates(prior,last,prevTime),fmt(k,priorTotal[k]))+
    cell('差额',diff)+cell('环比',text,tone)+(note?'<small>'+note+'</small>':'')+'</div>';
 }
 function warning(m){
  const {g,t}=m;
  if(!g)return '';
  const products=new Map(),details=new Map(),plans=new Map(g.orders.map(o=>[o.id,o]));
  const live=new Set(t.goods.orders.filter(o=>o.status==='加热中').map(o=>o.id));
  const active=id=>live.has(id);
  const mismatches=[];
  function check(id,v){
   if(!products.has(id))products.set(id,new Set());
   if(v.productId)products.get(id).add(matches(t,v)?t.productId:v.productId);
   if(!matches(t,v))mismatches.push([id,v]);
  }
  function flag(id,v,amount=0){
   if(matches(t,v)||products.get(id)?.size>1&&!active(id))return;
   const key=JSON.stringify([v.videoId||v.title,v.productId]);
   if(!details.has(key))details.set(key,{v,ids:new Set(),c:0});
   const item=details.get(key);
   item.ids.add(id);item.c+=amount;
  }
  // 按每笔计划核验整个采集期的挂载，含未起量素材。日期筛选只改变素材消耗。
  for(const o of g.orders)for(const v of o.materials||[])check(o.id,v);
  for(const v of g.rows)check(v.id,v);
  for(const w of g.weeks||[])for(const v of w.rows)check(v.id,v);
  for(const o of g.orders)if(!products.has(o.id))check(o.id,{title:'未返回视频挂载信息'});
  for(const [id,v] of mismatches)flag(id,v);
  const links=new Map();
  for(const o of g.orders){
   const set=new Set((o.materials||[]).filter(v=>matches(t,v)).map(v=>v.productId));
   links.set(o.id,set);
  }
  for(const v of g.rows)if(matches(t,v))links.get(v.id)?.add(v.productId);
  const across=g.orders.filter(o=>links.get(o.id).size>1&&products.get(o.id)?.size===1&&!([...details.values()].some(d=>d.ids.has(o.id))));
  const info=across.length?`<details class="crossLink"><summary>同书多链接 · ${across.length} 笔　${md(g.start)} – ${md(g.end)}</summary>${across.map(o=>'<p>'+esc(o.name)+' · '+esc(o.id)+' · '+esc([...links.get(o.id)].join(' / '))+'</p>').join('')}</details>`:'';
  if(!details.size)return info;
  for(const v of m.materials)if(v.videoId)flag(v.id,v,v.c);
  const mixed=new Set([...products].filter(([id,ids])=>ids.size>1&&active(id)).map(([id])=>id));
  const flagged=[...new Set([...details.values()].flatMap(d=>[...d.ids]))];
  const count=flagged.length-mixed.size;
  const summary=[mixed.size?'同计划混投 '+mixed.size+' 笔':'',count?'商品不符或待核 '+count+' 笔':'',flagged.some(active)?flagged.filter(active).length+' 笔仍在投':''].filter(Boolean).join(' · ');
  const flags=[...details.values()].sort((a,b)=>b.c-a.c).map(({v,ids,c})=>{
   const involved=[...ids].sort((a,b)=>Number(active(b))-Number(active(a)));
   const groups=group(involved,id=>plans.get(id)?.name||'计划名称待核');
   const names=groups.map(a=>esc(plans.get(a[0])?.name||'计划名称待核')+'（'+a.length+' 笔'+(a.some(active)?'，'+a.filter(active).length+' 笔在投':'')+'）').join('、');
   return `<div class="mismatch"><strong>${esc(v.author||'作者待核')} · ${esc(v.productName||'商品待核')} ${esc(v.productId)}</strong><p>${esc(v.title)}</p><span>${m.label} 素材消耗 ${m.available&&v.videoId?money(c):'—'}</span><p>涉及计划　${names}</p></div>`;
  }).join('');
  return `<details class="warn ${mixed.size?'wrong':''}"><summary><span role="alert">请注意　${summary}</span>　${md(g.start)} – ${md(g.end)}<b>查看视频与计划</b></summary><div class="target">目标商品　${esc(g.productName||t.productName)} ${esc(t.productId)}</div>${flags}</details>`+info;
 }
 function inventory({t,g,pick}){
  if(pick.key!=='history'||!t.catalog?.videos.length||!g)return '';
  const {checked,videos,totals}=t.catalog;
  const plans=g.orders.filter(o=>o.materials?.some(v=>matches(t,v)));
  const used=new Set(plans.flatMap(o=>o.materials.filter(v=>matches(t,v)).map(v=>v.videoId)));
  const mixed=plans.filter(o=>o.materials.some(v=>v.productId&&!matches(t,v)));
  const others=new Set(mixed.flatMap(o=>o.materials.filter(v=>v.productId&&!matches(t,v)).map(v=>v.productName+' '+v.productId)));
  const fresh=videos.filter(v=>!used.has(v.videoId)&&v.review===1);
  const check=videos.filter(v=>v.review!==1);
  const list=rows=>rows.map(v=>`<p>${date(v.createTime*1000)} · ${esc(v.author)} · ${esc(v.title||v.videoId)}</p>`).join('');
  return `<details class="crossLink"><summary>同商品 ${videos.length} 条视频 · 本户未投 ${fresh.length} 条 · 待复核 ${check.length} 条 · 历史混投 ${mixed.length} 笔</summary>
   <p>素材库核验于 ${stamp(checked)} · 商品 ${esc(t.productId)} · 历史关联 ${plans.length} 笔计划、${used.size} 条视频</p>
   ${totals?`<p>首次入库对账 · ${esc(totals.start)} 至 ${date(checked)}<br>订单详情累计　消耗 ${money(totals.c)} · 成交 ${money(totals.gmv)}（${num(totals.sales)} 笔）<br>逐日视频汇总　消耗 ${money(totals.cDay)} · 成交 ${money(totals.gmvDay)}（${num(totals.salesDay)} 笔）<br>指标卡按逐日视频汇总，两组数据不相加。</p>`:''}
   ${mixed.length?'<p>曾同时挂载 '+esc([...others].join('、'))+'，其他商品已分开统计。</p>':''}
   ${check.length?'<b>平台提示需复核，暂缓投放</b>'+list(check):''}
   <b>本户未投 · 建单前复核当前挂载</b>${list(fresh)}
   <details><summary>已关联的视频</summary>${list(videos.filter(v=>used.has(v.videoId)))}</details></details>`;
 }
 function card(m){
  const {key,g,t,pick,at,from,to,start,end}=m;
  const buttons=Object.entries(periods).filter(([k])=>k!=='history'||t.historyStart).map(([k,v])=>`<button data-period="${k}" aria-pressed="${pick.key===k}">${v}</button>`).join('');
  const dates=pick.key==='custom'&&start?`<div class="range"><input aria-label="开始日期" type="date" data-edge="from" min="${start}" max="${end}" value="${from}">至<input aria-label="结束日期" type="date" data-edge="to" min="${start}" max="${end}" value="${to}"></div>`:'';
  const z=m.available?total(m.rows):{};
  const updated=at?'更新 '+stamp(at).slice(5,16):'暂无记录';
  function tile(k,label,main,sub,count){
   const {tone,text}=change(k,z[k],m);
   return `<button class="metric" data-metric="${k}" data-scope="product" aria-haspopup="dialog" aria-controls="insight"><span><span>${label}</span>${count}</span><span class="number"><b>${main}</b></span><span class="delta">较${m.comparison.label} <strong class="${tone}">${text}</strong></span><span class="metricFoot"><span class="secondary">${sub}</span><small class="updated">${updated}</small></span></button>`;
  }
  const tiles=m.keys.map(k=>{
   const count=k==='gmv'&&z.sales!=null?`<small>${num(z.sales)} 笔</small>`:
    k==='roi'&&Number.isFinite(t.targetRoi)?`<small>目标 ${fmt('roi',t.targetRoi)}</small>`:'';
   let sub='';
   if(k==='gmv')sub='净成交 '+money(z.netGmv)+(z.netSales!=null?' · '+num(z.netSales)+' 笔':'');
   if(k==='roi')sub='净 ROI '+fmt('netRoi',z.netRoi);
   return tile(k,k==='c'&&g?'商品消耗':columns[k],fmt(k,z[k]),sub,count);
  }).join('');
  const note=m.available?'':`<p class="empty">${m.missing?'缺少 '+m.missing+' 的完整数据，已暂停汇总':start?'所选日期暂无完整数据，已记录 '+start+' 至 '+end:'这个任务还没有采集数据'}</p>`;
  return `<section class="task panel" id="task-${key}" data-task="${key}" data-from="${from}" data-to="${to}" data-end="${end||date(Date.now())}">
    <div class="heading">
     <h2 title="${esc(t.name)}">${esc(t.name)}</h2>${t.productId?'<button class="audBtn" data-audience aria-haspopup="dialog">人群画像</button>':''}${m.activity}
     <small class="dateRange">${m.label}${g?'':' · 按开投日'}</small>
     <details class="dates"><summary class="dateToggle">${periods[pick.key]} <span>${m.label}</span></summary><div class="periods" role="group" aria-label="日期">${buttons}</div></details>
    </div>${dates}
    <div class="metrics">${tiles}</div>${note}${warning(m)}${inventory(m)}</section>`;
 }
 if(typeof document==='undefined'){
  return (t,live,period,detail)=>{
   if(period&&(!Object.hasOwn(periods,period.key)||period.key==='custom'&&(
    ![period.from,period.to].every(d=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&add(d,0)===d)||
    period.to<period.from||Date.parse(period.to)-Date.parse(period.from)>366*86400000)))throw Error('日期范围无效');
   const m=model(t,{k:t.k},live,period);
   const {key,pick,from,to,label,available,comparison,keys,materials,g}=m;
   if(!detail)return {key,pick,html:card(m)};
   const ids=new Set(materials.map(r=>r.id));
   const during=r=>r.date>=from&&r.date<=to;
   return {key,pick,from,to,label,available,comparison,keys,materials,week:m.week&&{costs:m.week.costs},
    g:{orders:g.orders.filter(o=>ids.has(o.id)).map(({id,name,goal,bid,target})=>({id,name,goal,bid,target})),
     rows:from===to?[]:g.rows.filter(during),costs:(g.costs||[]).filter(during)}};
  };
 }
 $('readFrom').max=$('readTo').max=stamp(Date.now()).slice(0,10);
 const selector=$('allPeriod'),fromInput=$('allFrom'),toInput=$('allTo');
 for(const [key,label] of Object.entries(periods))if(key!=='history')selector.add(new Option(label,key));
 function applyPeriod(event){
  const a=viewAccount();
  if(!a)return;
  const key=selector.value,pick={key};
  if(key==='custom'){
   if(event.target===selector)fromInput.value=toInput.value=date(Date.now());
   for(const input of [fromInput,toInput])if(!input.reportValidity())return;
   if(fromInput.value>toInput.value){
    if(event.target===fromInput)toInput.value=fromInput.value;
    else fromInput.value=toInput.value;
   }
   pick.from=fromInput.value;pick.to=toInput.value;
  }
  shared.set(a.k,pick);
  for(const t of data.tasks)if(t.k===a.k)chosen.delete(String(t.t));
  chosen.delete('account'+a.k);
  draw();
 }
 selector.onchange=fromInput.onchange=toInput.onchange=applyPeriod;
 const dialog=$('insight'),body=$('insightBody');
 let models=[],drill=[];
 function report(m){
  const {k,scope}=focus,full=scope==='all',g=m.g;
  const rows=full?allocate(m.materials,m.week?.costs||g.costs?.filter(x=>x.date>=m.from&&x.date<=m.to)||[]):m.rows;
  const z=m.available?total(rows):{};
  const title=full?'关联计划总消耗':(k==='c'&&g?'商品消耗':columns[k]);
  const top=`<div class="row"><h2>${title}详情</h2><strong class="focusValue">${fmt(k,z[k])}</strong><small>${esc(m.t.name)} · ${m.label} · ${full?'含其他商品 · 按播放分摊':g?'目标商品':'按开投日汇总'}</small></div>${full?'':compareBox(m,k,z[k])}`;
  exportRows=[[m.t.name,m.from,m.to,title,fmt(k,z[k])],[]];
  drill=[];
  if(!m.available||!rows.length)return top+'<p class="empty">所选日期暂无可展示的明细</p>';
  const compare=g?['c','p','gmv','netGmv','roi','netRoi']:m.keys;
  const keys=[...new Set([k,...(k==='ctr'?['clicks','imps']:[]),...compare,...(k==='gmv'?['sales','netSales']:[])])];
  const plans=new Map(g?.orders.map(o=>[o.id,o]));
  const planKey=x=>x.id;
  const by={link:x=>x.productId||'链接待核',author:x=>x.author||'作者待核',video:x=>JSON.stringify([x.videoId,x.productId]),plan:planKey,goal:x=>plans.get(x.id)?.goal||'未识别'};
  const labels={link:'商品链接 ID',author:'作者',video:'视频',plan:'关联计划',goal:'投放目标'};
  const next={link:'author',author:'video',video:'plan'};
  function breakdown(source,level,save=false){
   const groups=group(source,by[level]).map(a=>({a,z:total(a)})).sort((a,b)=>Number(a.z[k]==null)-Number(b.z[k]==null)||(k==='cpm'||k==='cost'?1:-1)*(a.z[k]-b.z[k])||b.z.c-a.z.c);
   const head=[labels[level],...keys.map(q=>columns[q])];
   if(save)exportRows.push(head);
   const peak=Math.max(0,...groups.map(x=>x.z[k]||0));
   const html=groups.map(({a,z})=>{
    const x=a[0],o=plans.get(x.id);
    const name=level==='plan'?o.name+(o.bid?' · 出价 '+o.bid:'')+' · '+o.id+(o.target?' · '+o.target:''):level==='video'?x.title||'无标题':by[level](x);
    const values=keys.map(q=>fmt(q,z[q]));
    if(save)exportRows.push([name,...values]);
    const share=peak?Math.max(0,z[k]*100/peak):0;
    const suspect=full&&a.some(v=>!matches(m.t,v));
    const note=suspect?`<small class="alert">${level==='video'?esc(x.productName||'商品待核'):'含待核商品'}</small>`:'';
    const expandable=g&&next[level];
    const id=expandable?drill.push(()=>{
     if(level!=='author'||full)return breakdown(a,next[level]);
     const selected=new Set(a.map(v=>JSON.stringify([v.id,v.videoId,v.productId])));
     const weighted=allocate(m.materials,m.week?.costs||g.costs?.filter(x=>x.date>=m.from&&x.date<=m.to)||[]);
     return '<small>视频消耗按同一计划内播放占比分摊，零播放无法分摊。</small>'+breakdown(weighted.filter(v=>selected.has(JSON.stringify([v.id,v.videoId,v.productId]))),'video');
    })-1:-1;
    const first=expandable?`<button data-drill="${id}" aria-expanded="false">${esc(name)}</button>`:esc(name);
    return `<tr><td>${first}${note}</td><td class="value" style="--share:${share}%">${values[0]}</td>${values.slice(1).map(v=>`<td>${v}</td>`).join('')}</tr>`;
   }).join('');
   if(save){const z=total(source);exportRows.push(['合计',...keys.map(q=>fmt(q,z[q]))],[])}
   return `<div class="scroll ${level}"><table><thead><tr>${head.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${html}</tbody></table></div>`;
  }
  const summary=`<div class="related">${keys.filter(q=>q!==k).map(q=>`<span>${columns[q]} <b>${fmt(q,z[q])}</b></span>`).join('')}</div>`;
  const authors=breakdown(rows,'author',true);
  const links=g?'<details class="linkTable"><summary>分链接统计 · '+new Set(rows.map(x=>x.productId)).size+' 个链接</summary>'+breakdown(rows,'link',true)+'</details>':'';

  let trend='';
  if(m.from!==m.to){
   const daily=[];
   if(g){
    for(let d=m.from;d<=m.to;d=add(d,1)){
     const a=g.rows.filter(x=>x.date===d);
     daily.push({d,z:total(full?allocate(a,(g.costs||[]).filter(x=>x.date===d)):a.filter(x=>matches(m.t,x)))});
    }
   }else for(const [d,a]of Object.entries(Object.groupBy(rows,o=>o.day)).sort())daily.push({d,z:total(a)});
   const max=Math.max(0,...daily.map(x=>x.z[k]||0));
   exportRows.push(['日期',columns[k]],...daily.map(x=>[x.d,fmt(k,x.z[k])]),[]);
   trend=`<details><summary>每日走势</summary><div class="trend">${daily.map(x=>`<div><strong>${fmt(k,x.z[k])}</strong><i style="height:${max?Math.max(0,48*x.z[k]/max):0}px"></i><small>${md(x.d)}</small></div>`).join('')}</div><small>逐日合计可能与整周报表有差异。</small></details>`;
  }
  const allocation=k==='c'&&!full?'<button data-allocation>查看关联计划的播放分摊</button>':'';
  const extras=g?`<details><summary>投放目标与计划汇总</summary>${allocation}${breakdown(rows,'goal',true)}${breakdown(rows,'plan',true)}</details>`:'';
  return top+summary+links+`<h3>作者表现 <small>${g?'点作者看视频，点视频看关联计划':''}</small></h3>`+authors+trend+extras+
    (g?'<small class="footnote">'+(full?'关联计划按播放占比分摊。':'商品消耗取平台素材报表。')+'成交采用平台直接成交归因，视频挂载不能证明实际购买的商品。</small>':'');
 }
 body.onclick=e=>{
  if(e.target.closest('[data-allocation]')){
   focus.scope='all';body.innerHTML=report(models.find(m=>m.key===focus.key));body.scrollTop=0;return;
  }
  const b=e.target.closest('[data-drill]');if(!b)return;
  const row=b.closest('tr'),open=b.getAttribute('aria-expanded')==='true';
  if(open)row.nextElementSibling.remove();
  else row.insertAdjacentHTML('afterend',`<tr class="children"><td colspan="${row.cells.length}">${drill[+b.dataset.drill]()}</td></tr>`);
  b.setAttribute('aria-expanded',!open);
 };
 function fitNumbers(){
  const items=[...$('taskCards').querySelectorAll('.number b')];
  for(const el of items){el.style.fontSize='';el.style.transform=''}
  const sizes=items.map(el=>{
   const width=el.parentElement.clientWidth-2,max=parseFloat(getComputedStyle(el).fontSize);
   const fit=max*width/Math.max(1,el.offsetWidth);
   const digits=el.textContent.replace(/[^0-9]/g,'').length;
   const size=Math.max(40,Math.min(max-2*Math.max(0,digits-5),Math.floor(fit)));
   return {size,scale:Math.min(1,fit/size)};
  });
  items.forEach((el,i)=>{
   const {size,scale}=sizes[i];
   el.style.fontSize=size+'px';
   if(scale<1)el.style.transform='scaleX('+scale+')';
   el.closest('.metric').style.setProperty('--minor',Math.min(12,size/4)+'px');
  });
 }
 new ResizeObserver(fitNumbers).observe($('taskCards'));
 const pageSize=4;
 let page=0,accountKey;
 $('prevTasks').onclick=()=>{page--;draw()};
 $('nextTasks').onclick=()=>{page++;draw()};
 let drawing=0;
 const views=new Map();
 let viewVersion;
 function requestView(t,pick,detail){
  const url='/data?'+new URLSearchParams({view:t.t,version:data.version,...pick,detail:detail?1:0});
  if(detail)return api(url);
  if(viewVersion!==data.version){views.clear();viewVersion=data.version}
  if(views.has(url))return views.get(url);
  if(views.size>=24)views.delete(views.keys().next().value);
  const result=api(url).catch(e=>{if(views.get(url)===result)views.delete(url);throw e});
  views.set(url,result);
  return result;
 }
 async function showReport(m,save=false){
  const selection=focus;
  try{
   if(m.html&&m.version!==data.version)throw Error('数据已更新，请稍后重新查看');
   if(m.html&&!m.materials){
    if(!save)body.textContent='正在读取所选日期的明细…';
    const details=await requestView(m.t,m.pick,true);
    if(selection!==focus||!models.includes(m))return;
    Object.assign(m,details);
    m.rows=m.materials.filter(x=>matches(m.t,x));
   }
   const html=report(m);
   if(save){
    const result=await api('/export',true,JSON.stringify(exportRows));
    toast('已导出 '+result.name);
   }else body.innerHTML=html;
  }catch(e){
   if(save)toast(e.message);
   else if(selection===focus&&models.includes(m))body.textContent=e.message;
  }
 }
 async function draw(){
  const seq=++drawing;
  const a=viewAccount();
  $('taskPager').hidden=true;
  selector.disabled=!a;
  $('allDates').hidden=true;
  if(!a){$('taskCards').innerHTML='<p class="empty">请先在专用 Chrome 登录加热平台。</p>';return}
  const tasks=data.tasks.filter(t=>t.k===a.k);
  if(accountKey!==a.k){page=0;accountKey=a.k}
  const pages=Math.ceil(tasks.length/pageSize);
  page=Math.max(0,Math.min(page,pages-1));
  $('taskPager').hidden=pages<=1;
  $('taskPosition').textContent='第 '+(page+1)+' / '+pages+' 页';
  $('prevTasks').disabled=page===0;
  $('nextTasks').disabled=page>=pages-1;
  const common=shared.get(a.k);
  const visible=tasks.length?tasks.slice(page*pageSize,(page+1)*pageSize):[{name:a.legacy?'历史投放汇总':'账户汇总'}];
  const next=visible.map(t=>{
   if(!t.preview)return model(t,a,state.current?.k);
   const pick=chosen.get(String(t.t))||common||t.preview.pick;
   const cached=models.find(m=>m.t===t&&m.version===data.version&&JSON.stringify(m.pick)===JSON.stringify(pick));
   if(cached)return cached;
   if(JSON.stringify(pick)===JSON.stringify(t.preview.pick))return {...t.preview,t,version:data.version};
   return requestView(t,pick,false).then(x=>({...x,t,version:data.version}));
  });
  try{
   const result=next.some(x=>x instanceof Promise)?await Promise.all(next):next;
   if(seq!==drawing)return;
   models=result;
  }catch(e){if(seq===drawing)toast(e.message);return}
  const separate=tasks.some(t=>chosen.has(String(t.t)))||chosen.has('account'+a.k);
  selector.value=separate?'':common?.key||(models[0].pick.key==='today'&&tasks.every(t=>!t.goods||t.goods.end===date(Date.now()))?'today':'');
  if(selector.value==='custom'){
   $('allDates').hidden=false;
   fromInput.value=common.from;toInput.value=common.to;
  }
  const active=models.find(m=>m.key===focus?.key)||models[0];
  if(focus?.key!==active.key)focus={key:active.key,k:'c',scope:'product'};
  $('taskCards').innerHTML=models.map(m=>m.html||card(m)).join('');
  fitNumbers();
  if(dialog.open)showReport(active);
 }

 document.addEventListener('click',e=>{
  for(const menu of document.querySelectorAll('.heading details[open]'))if(!menu.contains(e.target))menu.open=false;
 });
 $('taskCards').onkeydown=e=>{
  const menu=e.target.closest('.heading details[open]');
  if(e.key==='Escape'&&menu){menu.open=false;menu.querySelector('summary').focus()}
 };
 async function interact(e){
  const b=e.target.closest('button,input'),el=b?.closest('[data-task]');
  if(!el||e.type!==(b.tagName==='INPUT'?'change':'click'))return;
  const key=el.dataset.task;
  if(b.hasAttribute('data-audience')){
   const task=models.find(m=>m.key===key)?.t;
   if(task)openAudience(task);
   return;
  }
  if(b.dataset.metric){
   focus={key,k:b.dataset.metric,scope:b.dataset.scope};
   showReport(models.find(m=>m.key===key));
   dialog.showModal();body.scrollTop=0;return;
  }
  {
   let next={key:b.dataset.period};
   if(next.key==='custom'){
    const end=el.dataset.end;
    next={key:'custom',from:end,to:end};
   }else if(b.dataset.edge){
    if(!b.value||!b.checkValidity()){b.reportValidity();b.value=el.dataset[b.dataset.edge];return}
    const {from,to}=el.dataset;
    next={key:'custom',from,to,[b.dataset.edge]:b.value};
    if(b.dataset.edge==='from'&&from===to)next.to=b.value;
    if(next.from>next.to)next[b.dataset.edge==='from'?'to':'from']=b.value;
   }
   chosen.set(key,next);
   if(focus.key!==key)focus={key,k:'c',scope:'product'};
  }
  await draw();
  {
   const target=b.dataset.edge?'[data-edge="'+b.dataset.edge+'"]':'[data-period="'+b.dataset.period+'"]';
   const task=$('task-'+key);if(!task)return;
   const button=task.querySelector(target);
   (button?.offsetWidth?button:task.querySelector('.dateToggle'))?.focus({preventScroll:true});
  }
 }
 $('taskCards').onclick=$('taskCards').onchange=interact;
 $('export').onclick=async()=>{
  if(!models.length)return;
  await showReport(models.find(m=>m.key===focus.key),true);
 };
 return {draw};
})();


if(typeof module!=='undefined')module.exports=panel;
