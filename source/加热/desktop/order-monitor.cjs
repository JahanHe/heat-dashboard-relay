'use strict';
const {createHash}=require('node:crypto');
const enabled=n=>Number.isInteger(n)&&n>=1&&n<=100;

function minutes(value){
  const match=/^(?:(\d+)天)?(?:(\d+(?:\.\d+)?)小时)?(?:(\d+)分(?:钟)?)?(?:(\d+)秒)?$/.exec(String(value??'').replace(/\s/g,''));
  if(!match||!match[0])return null;
  return Number(match[1]||0)*1440+Number(match[2]||0)*60+Number(match[3]||0)+Number(match[4]||0)/60;
}

function planFrom(detail,item){
  const fields=detail.settings||{},duration=minutes(fields['加热时长']);
  if(!(duration>0))return null;
  const plan={minutes:duration,goal:fields['优先提升目标']};
  if(!detail.verifiedVideoIds||!detail.rows?.length||!detail.planFields||!detail.platformConfig||!(item.budgetYuan>0)||
      !['优先提升目标','目标出价','加热方案','扣费方式'].every(k=>fields[k]&&!/^[-—]$/.test(fields[k])))return plan;
  const config=Object.entries({...fields,...detail.planFields}).sort(([a],[b])=>a.localeCompare(b,'zh-CN'));
  const videos=detail.rows.map(row=>[row.videoId,row.author]).sort(([a],[b])=>String(a).localeCompare(String(b)));
  if(videos.some(([id,author])=>!id||!author))return plan;
  plan.signature=createHash('sha256').update(JSON.stringify([item.kind,item.type,item.budgetYuan,detail.platformConfig,config,videos])).digest('hex');
  return plan;
}

function trigger(item,spendLimit,timeLimit){
  const reasons=[],spent=item.spentYuan,budget=item.budgetYuan;
  if(enabled(spendLimit)&&Number.isFinite(spent)&&Number.isFinite(budget)&&budget>0&&Math.round(spent*100)*100>=Math.round(budget*100)*spendLimit)
    reasons.push('已消耗 '+spent+' / '+budget+' 元（'+Number((spent/budget*100).toFixed(2))+'%），达到 '+spendLimit+'% 提醒线');
  const actual=item.sourceRow?.['实际加热时长'],elapsed=minutes(actual),duration=item.monitorPlan?.minutes;
  if(enabled(timeLimit)&&elapsed!=null&&duration>0&&elapsed*100>=duration*timeLimit)
    reasons.push('官网实际加热 '+actual+' / '+duration/60+' 小时，达到 '+timeLimit+'% 提醒线');
  return reasons.length?reasons.join('；')+'。原单仍在加热，立即续投可能同时消耗。':null;
}

function forecast(item,change,at,spendLimit,timeLimit){
  const spent=item.spentYuan,budget=item.budgetYuan;
  const money=Number.isFinite(spent)&&spent>=0&&Number.isFinite(budget)&&budget>0;
  const balance=money?Math.max(0,Math.round(budget*100)-Math.round(spent*100)):null;
  const toSpend=money&&enabled(spendLimit)?Math.max(0,Math.ceil(Math.round(budget*100)*spendLimit/100)-Math.round(spent*100)):null;
  const stamp=Date.parse(at),from=Date.parse(change?.from);
  const elapsedMinutes=minutes(item.sourceRow?.['实际加热时长']),durationMinutes=item.monitorPlan?.minutes||null;
  const toTime=enabled(timeLimit)&&durationMinutes>0&&elapsedMinutes!==null?Math.max(0,durationMinutes*timeLimit/100-elapsedMinutes):null;
  const same=change?.id===item.id&&change.before==='加热中'&&Date.parse(change.to)===stamp&&from<stamp;
  const spendDelay=toSpend===0?0:toSpend!==null&&same&&change.deltaYuan>0?(stamp-from)*toSpend/Math.round(change.deltaYuan*100):null;
  const estimate=delay=>delay!==null&&Number.isFinite(stamp+delay)&&stamp+delay<=8.64e15?new Date(stamp+delay).toISOString():null;
  const timeThresholdAt=estimate(toTime===null?null:toTime*60000),spendThresholdAt=estimate(spendDelay);
  const expectedReminderAt=[timeThresholdAt,spendThresholdAt].filter(Boolean).sort()[0]||null;
  let reason=trigger(item,spendLimit,timeLimit);
  if(!reason){
    if(!enabled(spendLimit)&&!enabled(timeLimit))reason='已关闭提前提醒，监测官网结束状态';
    else if(expectedReminderAt)reason=expectedReminderAt===timeThresholdAt?'按官网实际加热时长预计':'按最近两次实测消耗速度预计';
    else reason='读数不足，暂无法预计提醒时间';
  }
  return {budget:Number.isFinite(budget)?budget:null,remainingYuan:balance===null?null:balance/100,toSpendThresholdYuan:toSpend===null?null:toSpend/100,
    elapsedMinutes,durationMinutes,timeThresholdAt,spendThresholdAt,expectedReminderAt,reason,
    spendFrom:spendDelay>0?change.from:null,spendTo:spendDelay>0?change.to:null};
}

function concurrent(items){
  const active=items.filter(o=>o.kind==='标准订单'&&o.type==='短视频加热'&&o.status==='加热中');
  const groups=new Map();
  for(const o of active){
    const key=o.monitorPlan?.signature;
    if(!key)continue;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push({id:o.id,name:o.name});
  }
  return {active:active.length,verified:active.filter(o=>o.monitorPlan?.signature).length,byPlan:Object.fromEntries(groups)};
}
function peers(watch,id){
  const key=watch?.seen[id]?.signature;
  return (watch?.overlap?.byPlan?.[key]||[]).filter(o=>o.id!==id);
}
module.exports={minutes,planFrom,trigger,forecast,concurrent,peers};

// Use the confirmed delivery settings, omitting changing receipts, forecasts and account profile text.
function platformConfig(info){
  if(![info.duration,info.promotionType,info.promotionTarget,info.pricingMethod,info.billingMethod].every(Number.isFinite)||
      !info.targetUserInfo?.username||!info.createTs||!Number.isFinite(info.estimatedStartts))return null;
  const values={};
  for(const [key,value] of Object.entries(info)){
    if(/^(duration|promotionType|promotionTarget|pricingMethod|billingMethod|quota|shortKeyInfoList|excludeShortKeyInfoList|classification|enableEcSmartCoupon|unpublicized)$|audience|targeting|bidPrice|deliveryPeriod/i.test(key))values[key]=value;
  }
  values.author=info.targetUserInfo.username;
  values.project=Object.fromEntries(Object.entries(info.projectInfo||{}).filter(([k])=>!/^voucher/i.test(k)));
  values.start=info.estimatedStartts===info.createTs||info.estimatedStartts===0?'立即':info.estimatedStartts;
  const canonical=v=>Array.isArray(v)?v.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))):
    v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
  return createHash('sha256').update(JSON.stringify(canonical(values))).digest('hex');
}
module.exports.platformConfig=platformConfig;
