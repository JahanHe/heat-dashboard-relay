'use strict';
const message='北京时间午夜暂停，本轮读取已截断；01:00 后恢复采集。';
const scopedDeadline=new (require('node:async_hooks').AsyncLocalStorage)();
const deadline=()=>scopedDeadline.getStore()??(Number(process.env.WX_REPORT_READ_UNTIL)||0);
function runUntil(until,action){return scopedDeadline.run(until,action);}
function midnightDeadline(enabled,now=Date.now()){
  if(!enabled)return 0;
  const day=Math.floor((Number(now)+8*3600000)/86400000)*86400000-8*3600000;
  return Number(now)<day+3600000 ? day : day+86400000;
}
function expired(until=deadline(),now=Date.now()){return until>0&&now>=until;}
let cancellation;
function cancelOn(signal){cancellation=signal;}
function check(until=deadline()){if(cancellation?.aborted)throw Error('独立订单检测已停止');if(expired(until))throw Error(message);}
async function protect(page,until=deadline()){
  if(cancellation){
    check(until);
    const signal=cancellation,stop=()=>void page.close({reason:'独立订单检测已停止'}).catch(()=>{});
    signal.addEventListener('abort',stop,{once:true});page.once('close',()=>signal.removeEventListener('abort',stop));
  }
  if(!until)return;
  check(until);
  const timer=setTimeout(()=>void page.close({reason:message}).catch(()=>{}),Math.max(0,until-Date.now()));
  timer.unref();page.once('close',()=>clearTimeout(timer));
  // After a sleeping computer wakes, a queued request can run before the deadline timer.
  await page.route('**/*',route=>expired(until)?route.abort().catch(()=>{}):route.fallback().catch(()=>{}));
  check(until);
}
module.exports={message,deadline,midnightDeadline,expired,check,protect,cancelOn,runUntil};
