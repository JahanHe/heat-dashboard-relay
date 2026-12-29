'use strict';
const {createHash}=require('node:crypto');
const {connect,backgroundPage,readOrderFields}=require('../promote.cjs');
const embedded=require('../embedded-browser.cjs');
const {runPlan,finishPlan,validate,selectVideos,coverSelector,pickerSelector}=require('../plan.cjs');
const {saveReview,submitReview,inspectReview,claimedOrderId}=require('../submit.cjs');
const {readData}=require('../data.cjs');
const origin='https://channels.weixin.qq.com';
const root=origin+'/promote/pages/platform/';
const requireMatch=(condition,message)=>{if(!condition)throw Error(message);};
const hash=value=>createHash('sha256').update(String(value)).digest('hex');
function coverKey(src){
  const u=new URL(src);requireMatch(['http:','https:'].includes(u.protocol),'无法核验素材封面地址');
  u.searchParams.sort();
  return hash(u.host+u.pathname+u.search);
}
const validId=id=>typeof id==='string'&&/^\d{10}_\d+$/.test(id);
const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
function orderName(d,original){
  requireMatch(typeof original==='string'&&original.trim(),'未取得完整原单名称');
  const name=d.nameEdited===true?d.name:original;
  requireMatch(typeof name==='string'&&name.trim(),'请填写订单名称');return name;
}
// Read-only recognition of older approvals. This suffix is never written to a new order.
function legacyQuoteName(d,approved){
  if(!approved?.name||!d.name||!d.id||!d.account)return false;
  for(const replacement of d.replacementAt?[[],[d.replacementAt]]:[[]]){
    const tail='·'+hash(JSON.stringify([d.account,d.id,approved.date,...replacement])).slice(0,10);
    if(!approved.name.endsWith(tail))continue;
    let stem=d.name.trim().slice(0,25-tail.length);
    if(/[\uD800-\uDBFF]$/.test(stem))stem=stem.slice(0,-1);
    if(stem&&approved.name===stem+tail)return true;
  }
  return false;
}
async function identity(page,account){
  requireMatch(typeof account==='string'&&account.trim(),'缺少企业账号');
  await page.goto(root+'home',{waitUntil:'domcontentloaded'});const current=(await require('./account-id.cjs').readPageAccount(page)).trim();
  requireMatch(current===account&&new URL(page.url()).origin===origin,'当前官网登录企业与订单不一致');
}
async function withPage(account,work,{readUntil,signal,accountId,context}={}){
  const browser=context?null:await connect(readUntil);let page,keep=false,ttl=0,closing;
  const release=()=>closing||=(async()=>{try{await page?.close().catch(()=>{});}finally{await browser?.close();}})();
  const abort=()=>{if(page&&!keep)void release().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try{
    signal?.throwIfAborted();page=await backgroundPage(context||browser.contexts()[0],{readUntil});signal?.throwIfAborted();
    page.setDefaultTimeout(12000);
    if(accountId){
      page.setDefaultNavigationTimeout(45000);
      const who=await require('./account-id.cjs').readAccountIdentity(page,{accountInfoOnly:true});
      requireMatch(who.id===accountId&&who.name===account,'官网加热账号已更换，无法核对这组选单');
    }else await identity(page,account);
    signal?.throwIfAborted();
    return await work(page,(duration=0)=>{keep=true;ttl=duration;});
  } finally{
    signal?.removeEventListener('abort',abort);
    if(keep&&ttl>0){
      const timer=setTimeout(()=>void release().catch(()=>{}),ttl);timer.unref();
      if(context)page.once('close',()=>clearTimeout(timer));
    }
    else if(keep&&!signal?.aborted)await browser?.close();
    else await release();
  }
}
async function detail(page,id,includeMetrics=false){
  requireMatch(validId(id),'官网订单编号格式有误');const url=new URL(root+'short-video/detail');url.search=new URLSearchParams({promotionId:id,from:'OrderList'});
  const [response]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).origin===origin&&new URL(r.url()).pathname.endsWith('/getFeedPromotionOrderDetail'),{timeout:30000}),page.goto(url.href,{waitUntil:'domcontentloaded'})]);
  const json=await response.json(),data=json?.data,order=(data?.resp??data)?.order;requireMatch(response.ok()&&!json.errCode&&!json.errcode&&!data?.baseResp?.errcode&&order?.orderInfo?.promotionId===id&&order.feedMaterialList?.length,'无法核实指定订单及素材');
  const videos=order.feedMaterialList.map(({finderObject:f,indicator})=>{
    const video={title:f?.description||'',author:f?.accountInfo?.nickName||'',coverHash:f?.coverUrl?hash(f.coverUrl):'',coverKey:f?.coverUrl?coverKey(f.coverUrl):'',videoId:f?.globalExportId||f?.exportId||''};
    if(includeMetrics){
      const m=require('../order-videos.cjs').measures(indicator||{});
      video.metrics={'消耗（元）':m.spendYuan,'曝光':m.exposures,'播放':m.plays,'关注':m.follows,'商品点击':m.clicks,'直接成交单数':m.directOrders,'直接成交金额（元）':m.directGmvYuan,'直接成交 ROI':m.directROI};
    }
    return video;
  });
  return {info:order.orderInfo,authors:order.feedMaterialList.map(x=>x.finderObject?.accountInfo?.exportUsername),videos};
}
async function captureOrderScreenshot({account,accountId,sourceId,readUntil,signal}){
  requireMatch(typeof account==='string'&&account.trim()&&typeof accountId==='string'&&accountId.trim()&&validId(sourceId),'原单截图缺少账号或完整订单编号');
  return withPage(account,async page=>{
    await page.setViewportSize({width:1280,height:1000});
    const {videos}=await detail(page,sourceId,true);
    await readOrderFields(page,sourceId);
    function check(){
      signal?.throwIfAborted();
      requireMatch(!readUntil||Date.now()<readUntil,'原单截图读取时限已到');
      const u=new URL(page.url());
      requireMatch(u.origin===origin&&u.pathname==='/promote/pages/platform/short-video/detail'&&u.searchParams.getAll('promotionId').join()===sourceId,'官网已离开原单详情');
    }
    check();
    const shot=await require('./order-screenshot.cjs').captureDetailPages(page,{sourceId,videos,check});
    try{
      await readOrderFields(page,sourceId);check();
      const who=await require('./account-id.cjs').readAccountIdentity(page,{accountInfoOnly:true});
      requireMatch(who.name===account&&who.id===accountId,'拍摄过程中官网登录账号发生变化');
      return shot;
    }catch(error){for(const part of shot.parts)part.bytes.fill(0);throw error;}
  },{accountId,readUntil,signal});
}
// The clone uses short-lived export IDs in its price request. The material response maps them to the original video IDs.
function cloneSelection(videos,materials,exportIds){
  if(!Array.isArray(materials)||!Array.isArray(exportIds)||new Set(exportIds).size!==exportIds.length)return null;
  const ids=new Map(),source=new Map(videos.map(v=>[v.videoId,v]));
  if(source.size!==videos.length||videos.some(v=>!v.videoId))return null;
  for(const m of materials){
    const v=source.get(m?.video?.globalExportId)||source.get(m?.video?.exportId);
    if(!v)continue;
    for(const id of [m.reqExportId,m.video.exportId,m.video.globalExportId].filter(Boolean)){
      if(ids.has(id)&&ids.get(id)!==v)return null;
      ids.set(id,v);
    }
  }
  const selected=exportIds.map(id=>ids.get(id));
  if(selected.some(v=>!v)||new Set(selected).size!==selected.length)return null;
  return {selected,missing:videos.filter(v=>!selected.includes(v))};
}
async function openClone(page,id){
  const createPage=url=>url.origin===origin&&url.pathname==='/promote/pages/platform/create-order';
  try{
    await page.getByText('再来一单',{exact:true}).filter({visible:true}).click();
    await page.waitForURL(createPage);
  }catch(error){
    if(createPage(new URL(page.url())))return;
    throw Object.assign(Error('原单 '+id+' 的详情页未能打开「再来一单」。请在内嵌官网按该编号查看订单详情，核对登录、订单状态和复制入口。'),{code:'ORDER_CLONE_ENTRY',cause:error});
  }
}
async function copyPlan(page,d,spec,relocate){
  if(relocate)await listStatus(page,d.sourceId);
  const source=await detail(page,d.sourceId);
  spec.name=orderName(d,source.info.orderName);validate(spec);
  const response=(name,matches=()=>true)=>page.waitForResponse(r=>{
    const u=new URL(r.url());return u.origin===origin&&u.pathname.endsWith('/'+name)&&r.ok()&&matches(r);
  },{timeout:15000}).catch(()=>null);
  const materialInfo=response('batchGetVideoMaterialInfo').then(async r=>{
    const json=await r?.json();return json&&!json.errCode&&!json.data?.baseResp?.errcode?(json.data?.resp||json.data)?.details:null;
  }).catch(()=>null);
  const quotedIds=response('inquiryPromotionPrice',r=>Array.isArray(r.request().postDataJSON()?.exportIds)).then(async r=>{
    const json=await r?.json();return json&&!json.errCode&&!json.data?.baseResp?.errcode&&(json.data?.resp||json.data)?.priceInfo?r.request().postDataJSON().exportIds:null;
  }).catch(()=>null);
  await openClone(page,d.sourceId);
  const covers=page.locator(coverSelector).filter({visible:true});
  await page.locator('input[placeholder="输入订单名称"]').waitFor();
  // Wait for the official clone to finish restoring its original settings before changing them.
  await page.waitForFunction(name=>document.querySelector('input[placeholder="输入订单名称"]')?.value.trim()===name.trim(),source.info.orderName,{timeout:10000});
  const sameMaterials=same(source.videos.map(v=>v.title),d.videos)&&[...new Set(source.videos.map(v=>v.author))].join('、')===d.author;
  let videos;
  if(sameMaterials){
    requireMatch(source.videos.every(v=>v.videoId&&v.title&&v.coverHash)&&new Set(source.videos.map(v=>v.videoId)).size===source.videos.length,'原单部分素材缺少可核验的官网编号');
    const proof=cloneSelection(source.videos,await materialInfo,await quotedIds);
    if(proof?.missing.length){
      const missing=proof.missing.map(v=>'「'+v.title+'」').join('、');
      throw Error('原单 '+d.sourceId+' 有 '+source.videos.length+' 条视频，官网「再来一单」报价仅选中 '+proof.selected.length+' 条，缺少 '+missing+'。已保留待办，稍后重新核实。');
    }
    await covers.nth(source.videos.length-1).waitFor({timeout:10000}).catch(()=>{throw Error('原单 '+d.sourceId+' 有 '+source.videos.length+' 条视频，复制页未返回全部素材，缺少项的官网编号暂未查明');});
    const visible=await covers.evaluateAll(es=>es.map(e=>e.getAttribute('src')));
    requireMatch(visible.length===source.videos.length,'复制页素材数量与原单不一致');
    if(proof)videos=proof.selected.map((v,i)=>({...v,coverHash:hash(visible[i])}));
    else{
      const sourceByCover=new Map(source.videos.map(v=>[v.coverKey,v]));
      requireMatch(sourceByCover.size===source.videos.length&&same(visible.map(coverKey),sourceByCover.keys()),'复制页未能核实原单的全部素材编号及封面');
      videos=visible.map(src=>({...sourceByCover.get(coverKey(src)),coverHash:hash(src)}));
    }
  }else{
    await page.getByText('订单预算',{exact:true}).first().waitFor();
    // Wait for clone data (including unavailable/deleted videos) before clearing preselected cards.
    await page.getByText('账户余额类型',{exact:true}).first().waitFor({timeout:15000});
    if(await page.locator('.select-videos-dialog').count()){
      await page.getByText(/^(管理|添加)$/).filter({visible:true}).click();
      const picker=page.locator(pickerSelector);
      await picker.waitFor();
      const clear=picker.getByText('清空',{exact:true});
      if(await clear.isVisible())await clear.click();
    }
    const cards=page.locator('.feed-card.large:visible');
    let remaining=await cards.count();
    while(remaining){
      const card=cards.last();await card.hover();await card.locator('.remove-icon').click();
      await page.waitForFunction(n=>[...document.querySelectorAll('.feed-card.large')].filter(e=>e.getClientRects().length).length<n,remaining);
      remaining=await cards.count();
    }
    const picker=page.locator(pickerSelector);
    if(!await picker.isVisible())await page.getByText('添加视频',{exact:true}).filter({visible:true}).click();
    videos=await selectVideos(page,spec);
  }
  const plan=await finishPlan(page,spec,videos);
  d.sourceName=source.info.orderName;d.name=plan.name;
  return plan;
}
async function prefill(draft,reviewDir,readUntil,{relocate=false,context,retain=true,onReviewPage}={}){
  requireMatch(draft?.id&&draft.account&&draft.date,'请填写账号、新单标识和投放日期');
  const spec={author:draft.author,videos:draft.videos,budget:draft.budget,goal:draft.goal,name:draft.sourceId?undefined:orderName(draft,draft.name),hours:draft.hours,charge:'预先扣费',startDay:draft.date};
  if(draft.bid!=null&&draft.bid!=='')spec.bid=Number(draft.bid);
  validate(spec);
  return withPage(draft.account,async(page,keep)=>{
    const plan=draft.sourceId?await copyPlan(page,draft,spec,relocate):await runPlan(page,spec);
    const review=await saveReview(page,draft.account,{...plan,accountId:draft.accountId},reviewDir,readUntil,{persist:retain});
    if(retain){keep(Math.max(1000,Date.parse(review.expiresAt)-Date.now()+5000));onReviewPage?.(page);}
    return {...review,bid:plan.bid,startAt:plan.startAt,sourceId:draft.sourceId||null,preparedAt:new Date().toISOString()};
  },{readUntil,accountId:draft.accountId,context});
}
function verifyOrder(d,order,id=d.orderId||d.newOrderId||d.candidateOrderId){
  const r=d.review,i=order.info;
  requireMatch(validId(id)&&id!==d.sourceId&&i.promotionId===id&&[d.orderId,d.newOrderId,d.candidateOrderId].every(known=>!known||known===id),'本次提交回执与官网新单编号不一致');
  requireMatch(r?.account===d.account&&typeof r.name==='string'&&r.name.trim()&&r.budget===d.budget,'缺少本次续投的可靠核对单');
  requireMatch(i.orderName===r.name&&Number(i.quota)===Math.round(r.budget*100),'官网新单名称或金额与核对单不符');
  const ts=Number(i.createTs)*1000;
  requireMatch(Number.isFinite(ts)&&Number.isFinite(Date.parse(r.preparedAt))&&ts>=Date.parse(r.preparedAt)-60000,'官网订单创建早于这次预填');
  const matched=r.videos?.length===order.videos.length&&r.videos.every(v=>v.videoId?order.videos.some(x=>x.videoId===v.videoId):order.videos.some(x=>x.title===v.title&&x.author===r.author&&x.coverHash===v.coverHash));
  requireMatch(matched&&order.videos.every(v=>v.videoId)&&new Set(order.videos.map(v=>v.videoId)).size===order.videos.length,'新订单的作者或素材与核对单不一致');return i;
}
async function reconcile(draft,orderId=draft.candidateOrderId,onCandidate,reviewDir,context){
  const r=draft.review;
  requireMatch(r?.account===draft.account&&typeof r.name==='string'&&r.name.trim()&&r.budget===draft.budget,'缺少本次续投的可靠核对单');
  if(orderId!=null)requireMatch(validId(orderId)&&orderId!==draft.sourceId&&(!draft.candidateOrderId||draft.candidateOrderId===orderId),'需核对与本次官网回执相符的完整新编号');
  else requireMatch(draft.submitAt,'仅可查回已进入提交流程的订单');
  return withPage(draft.account,async page=>{
    if(!orderId){
      orderId=await claimedOrderId(page.context(),r,reviewDir);
      requireMatch(validId(orderId)&&orderId!==draft.sourceId,'本次提交尚未取得官网新单完整编号，待回查提交回执');
      await onCandidate?.(orderId);
    }
    const i=verifyOrder(draft,await detail(page,orderId),orderId);
    const status=(await listStatus(page,orderId))?.trim();
    requireMatch(status&&!['—','-','未知','待核对'].includes(status),'官网尚未返回新单的明确状态');
    return {orderId:i.promotionId,cashDue:receiptCash(i),voucherCount:Array.isArray(i.voucherInfos)?i.voucherInfos.length:null,status,verifiedAt:new Date().toISOString()};
  },{accountId:draft.accountId,context});
}
async function recheck(draft,reviewDir) {
  const r=draft?.review;requireMatch(r&&r.name===draft.name&&r.account===draft.account&&r.budget===draft.budget,'核对单与草稿不一致');
  const browser=await connect();try{await inspectReview(browser.contexts()[0],{reviewId:r.reviewId,sourceId:draft.sourceId,account:r.account,accountId:draft.accountId,budget:r.budget,cashDue:r.cashDue,acceptedTerms:r.terms,confirmSubmit:true},reviewDir);return true;}finally{await browser.close();}
}
async function submit(draft,terms,reviewDir,onCandidate){
  const r=draft?.review;requireMatch(r&&r.name===draft.name&&r.account===draft.account&&r.budget===draft.budget&&terms===r.terms,'企业、预算、名称或协议与核对单不一致');
  let candidateOrderId;
  const remember=async id=>{candidateOrderId=id;await onCandidate?.(id);};
  const browser=await connect().catch(error=>{error.beforeSubmitClaim=true;throw error;});
  try{
    const receipt=await submitReview(browser.contexts()[0],{reviewId:r.reviewId,sourceId:draft.sourceId,account:r.account,accountId:draft.accountId,budget:r.budget,cashDue:r.cashDue,acceptedTerms:terms,confirmSubmit:true},reviewDir);
    if(validId(receipt.orderId)&&receipt.orderId!==draft.sourceId)await remember(receipt.orderId);
  }finally{await browser.close();}
  try{return await reconcile(draft,candidateOrderId,remember,reviewDir);}
  catch(error){return {candidateOrderId,reason:error.message};}
}
function batchIds(drafts){
  requireMatch(Array.isArray(drafts)&&drafts.length>0,'请选择待支付的新订单');
  const ids=drafts.map(d=>d.orderId||d.newOrderId);
  requireMatch(drafts.every(d=>d.account===drafts[0].account)&&ids.every(validId)&&new Set(ids).size===ids.length,'批次账号或新单编号无法匹配');return ids;
}
function rowId(text){return text.match(/(?:^|\s)(\d{10}_\d+)\s*$/)?.[1]||null;}
async function checkedRows(dialog){
  const rows=dialog.locator('table:visible tbody tr').filter({has:dialog.page().locator('input[type=checkbox]:checked')});
  return rows.evaluateAll(nodes=>nodes.map(row=>{
    const values=[...row.querySelectorAll('td .text-fg-2')].map(e=>e.textContent.trim()).filter(id=>/^\d{10}_\d+$/.test(id));
    const headers=[...(row.closest('table')?.tHead?.rows[0]?.cells||[])].filter(th=>
      /^(?:订单金额|现金应付金额|待支付金额|应付金额)(?:[（(]元[）)])?$/.test(th.innerText.replace(/\s/g,'')));
    const column=headers.length===1&&headers[0].colSpan===1?headers[0]:null;
    let amount=column?row.cells[column.cellIndex]?.innerText.trim()||'':'';
    if(column&&/[（(]元[）)]/.test(column.innerText)&&/^[\d,]+(?:\.\d{1,2})?$/.test(amount))amount+='元';
    return {id:values.length===1?values[0]:null,amount};
  }));
}
async function checkedIds(dialog){return (await checkedRows(dialog)).map(row=>row.id);}
async function selectBatchRows(dialog,ids){
  const body=dialog.locator('table:visible tbody tr');
  for(const id of ids){
    const idCell=dialog.page().locator('td .text-fg-2').filter({hasText:new RegExp('^\\s*'+id+'\\s*$')});
    const match=body.filter({has:idCell}).filter({has:dialog.page().locator('input[type=checkbox]')});
    let previous=-1;
    for(let step=0;step<100&&!await match.count();step++){
      const n=await body.count();if(previous===n)break;previous=n;
      const view=dialog.locator('.table-container:visible');
      await view.evaluate(e=>{const sc=[e,...e.querySelectorAll('*')].filter(x=>x.scrollHeight>x.clientHeight+5&&/auto|scroll/.test(getComputedStyle(x).overflowY));for(const s of sc)s.scrollTop=s.scrollHeight;});
      await dialog.page().waitForFunction(old=>[...document.querySelectorAll('.finder-ui-desktop-dialog')].filter(d=>d.getClientRects().length).some(d=>d.querySelectorAll('tbody tr').length>old),n,{timeout:2400}).catch(()=>{});
    }
    requireMatch(await match.count()===1,'批量支付列表缺少唯一的订单 '+id);
    const box=match.locator('input[type=checkbox]');requireMatch(await box.isEnabled(),'本批订单不可一起支付');if(!await box.isChecked())await box.locator('..').click();
    requireMatch(await box.isChecked(),'官网订单勾选失败 '+id);
  }
  const checked=await checkedIds(dialog);
  requireMatch(same(checked,ids),'官网实际勾选订单与本批清单不一致');
}
const centsField=v=>(typeof v==='number'||typeof v==='string'&&/^\d+$/.test(v))&&Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):null;
const yuanCents=v=>typeof v==='number'&&Number.isSafeInteger(Math.round(v*100))&&v>=0&&Math.round(v*100)/100===v?Math.round(v*100):null;
function reviewedCash(d){
  const budget=yuanCents(d.budget),r=d.review||{},legacy=r.cashDue===undefined&&r.discount===undefined;
  const cents=legacy?budget:yuanCents(r.cashDue),discount=legacy?0:yuanCents(r.discount);
  requireMatch(budget>0&&budget===yuanCents(r.budget)&&cents!==null&&discount!==null&&budget===cents+discount,'核对单的预算、优惠券抵扣与现金应付不一致，请重新核对');
  return {budget,discount,cents};
}
function receiptCash(info){
  const due=centsField(info.paymentInfo?.cashInfo?.payAmountInCents),beans=info.paymentInfo?.wecoinInfo?.payAmount;
  return due!==null&&(beans==null||centsField(beans)===0)?due/100:null;
}
function verifyCashDetail(info,order){
  requireMatch(receiptCash(info)!==null,'官网新单未返回可核实的纯现金应付金额');
  const actual=receiptCash(info),expected=order.cents/100;
  requireMatch(actual===expected,'官网新单现金应付 ¥'+actual.toFixed(2)+'，原核对单 ¥'+expected.toFixed(2)+'，请重新核对优惠券与付款金额');
  requireMatch(!info.voucherInfos?.length||order.discount>0,'官网新单出现未经核对的优惠券');
}
function refreshAuthorizedQuote(d,info,price,order,acceptQuote){
  const cents=yuanCents(receiptCash(info)),discount=order.budget-cents,hasVoucher=Array.isArray(info.voucherInfos)&&info.voucherInfos.length>0;
  if(cents===null||cents===order.cents||!acceptQuote||discount<0||(discount>0)!==hasVoucher||
    info.voucherInfos!=null&&!Array.isArray(info.voucherInfos)||info.promotionId!==d.orderId)return false;
  const current={...order,cents,discount,hasVoucher};
  if(cashQuote(current,price)||!acceptQuote(d,{orderId:d.orderId,budget:order.budget/100,cashDue:cents/100,discount:discount/100}))return false;
  Object.assign(order,current);return true;
}
function cashDisplayed(text,amount){
  const wording=String(text);
  if(/充值|兑换|混合支付|余额不足/.test(wording))return false;
  const amounts=fragment=>[...fragment.matchAll(/(?:[￥¥]\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*元)/g)]
    .map(m=>Math.round(Number((m[1]||m[2]).replaceAll(',',''))*100));
  const labeled=[...wording.matchAll(/(?:应付金额|待支付金额|支付金额|实付金额|本单应付|应付总额|合计应付|需支付|合计)[\s：:]*([￥¥]\s*[\d,]+(?:\.\d{1,2})?|[\d,]+(?:\.\d{1,2})?\s*元)/g)].flatMap(m=>amounts(m[1]));
  const currency=labeled.length?labeled:amounts(wording);
  return currency.length>0&&currency.every(v=>v===amount);
}
async function detailShowsDue(page,id,cents){
  const url=new URL(page.url());
  if(url.origin!==origin||url.pathname!=='/promote/pages/platform/short-video/detail'||url.searchParams.get('promotionId')!==id)return false;
  const label=page.getByText('需支付',{exact:true}).filter({visible:true});
  if(await label.count()!==1)return false;
  const amount=await label.evaluate(el=>{
    for(let node=el.parentElement,level=0;node&&level<4;level++,node=node.parentElement){
      const match=node.innerText.trim().match(/^需支付\s*[￥¥]\s*(\d[\d,]*(?:\.\d{1,2})?)\s*元?$/);
      if(match)return match[1].replaceAll(',','');
    }
    return null;
  });
  return amount!==null&&yuanCents(Number(amount))===cents;
}
async function originalCode(element,frame,images){
  const source=await element.evaluate(async el=>{
    const image=el instanceof HTMLImageElement;
    if(!image&&!(el instanceof HTMLCanvasElement))return null;
    if(image){if(!el.complete||!el.naturalWidth)return null;await el.decode();}
    const width=image?el.naturalWidth:el.width,height=image?el.naturalHeight:el.height;
    if(width<90||width!==height||width>2048)return null;
    try{
      const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,width,height);ctx.drawImage(el,0,0);
      return {png:canvas.toDataURL('image/png')};
    }catch{return image?{src:el.currentSrc}:null;}
  }).catch(()=>null);
  if(!source||source.png)return source?.png||null;
  // Read the exact image response this verified cashier frame already loaded, without refetching it.
  const response=images.findLast(r=>r.url()===source.src&&r.frame()===frame);
  const type=response?.headers()['content-type']?.split(';')[0].trim().toLowerCase();
  if(!['image/png','image/jpeg','image/webp','image/gif'].includes(type))return null;
  const bytes=await response.body().catch(()=>null);
  if(!bytes?.length||bytes.length>2*1024*1024)return null;
  const base64=bytes.toString('base64');
  if(type==='image/png')return 'data:image/png;base64,'+base64;
  return frame.evaluate(async({data,type})=>{
    const blob=new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type});
    const bitmap=await createImageBitmap(blob);
    try{
      if(bitmap.width<90||bitmap.width!==bitmap.height||bitmap.width>2048)return null;
      const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
      canvas.getContext('2d').drawImage(bitmap,0,0);return canvas.toDataURL('image/png');
    }finally{bitmap.close();}
  },{data:base64,type}).catch(()=>null);
}
async function locateCode(page,total,timeout=30000,{manualFallback=false,cashierProof,receipt,images=[],signal}={}){
  const end=performance.now()+timeout;let rejected;
  while(performance.now()<end){
    signal?.throwIfAborted();
    if(page.isClosed())throw Error('本组官网付款页已关闭，未取得可核验的付款码');
    const visible=[];
    for(const f of page.frames()){
      if(f===page.mainFrame())continue;
      const cashier=await f.evaluate(manual=>location.origin==='https://webeans.my-qcloud.com'&&location.pathname==='/sdk/'&&
        location.hash.split('?')[0]==='#/consume/qrcode'&&(!manual||!new URLSearchParams(location.hash.split('?')[1]).getAll('secretPay').some(v=>v!=='0')),
      manualFallback).catch(()=>false);
      if(!cashier)continue;
      const scope=f.locator('body'),text=await scope.innerText({timeout:1200}).catch(()=>'');
      if(!/扫码.*支付|支付.*扫码/.test(text))continue;
      // The WeChat SDK can show just this instruction. In that layout the bound parent order supplies the payable amount.
      const lines=text.trim().split(/\s+/);
      const needsQuickPayConsent=lines.includes('本次提交需授权开启免验证');
      const instructions=lines.includes('使用手机微信扫码确认支付')&&lines.every(t=>['本次提交需授权开启免验证','使用手机微信扫码确认支付'].includes(t));
      if(!cashDisplayed(text,total)&&!(instructions&&await cashierProof?.()))continue;
      const codes=scope.locator('img[alt*=qrcode i]:visible,canvas:visible,img[alt*="二维码"]:visible,img[src^="data:image"]:visible,[class*="qrcode"] img:visible,[class*="qr-code"] img:visible');
      for(const element of await codes.all()){
        // An unmounted Electron worker can lack screen coordinates while its SDK image has a normal layout and decoded pixels.
        const sized=await element.evaluate(e=>{const r=e.getBoundingClientRect();return r.width>=90&&r.height>=90&&Math.abs(r.width-r.height)<4;}).catch(()=>false);
        if(sized)visible.push({element,frame:f,needsQuickPayConsent});
      }
    }
    if(visible.length>1)throw Error('官网出现多个匹配付款码，请直接核对本批用途');
    if(visible.length===1){
      if(!await receipt)throw Error('官网未返回能匹配本组待付订单的取码回执');
      const png=await originalCode(visible[0].element,visible[0].frame,images);
      if(png&&png!==rejected){
        try{require('./payment-image.cjs').checkedPaymentImage(png);return {image:png,needsQuickPayConsent:visible[0].needsQuickPayConsent};}
        catch{rejected=png;}
      }
    }
    signal?.throwIfAborted();
    await new Promise(r=>setTimeout(r,Math.min(350,Math.max(0,end-performance.now()))));
  }
  throw Error('未取得可解码且与本组应付金额一致的官网付款码原图，请重新获取');
}
function mustScan(coAuthors,quota){
  const noCoAuthors=Array.isArray(coAuthors?.coAuthors)&&coAuthors.coAuthors.length===0&&Number(coAuthors.totalCount)===0&&coAuthors.totalCount!=null;
  const exhausted=quota?.quotaUnlimited===false&&quota.totalQuota!=null&&quota.usedQuota!=null&&Number.isFinite(Number(quota.totalQuota))&&Number.isFinite(Number(quota.usedQuota))&&Number(quota.totalQuota)<=Number(quota.usedQuota);
  return noCoAuthors||exhausted;
}
function readMode(page,name,orderId){
  return page.waitForResponse(r=>{
    const url=new URL(r.url());
    if(!r.ok()||url.origin!==origin||!url.pathname.endsWith('/'+name))return false;
    if(!orderId)return true;
    try{
      const payload=r.request().postDataJSON(),req=payload?.req??payload;
      return req?.promotionId===orderId;
    }catch{return false;}
  },{timeout:name==='inquiryPromotionPrice'?30000:10000}).then(r=>r.json()).then(j=>{
    const data=j?.data;
    return !data||data.baseResp?.errcode||j.errcode||j.errCode?null:(data.resp??data);
  }).catch(()=>null);
}
async function readPaymentReply(page,orderIds){
  const api=orderIds.length===1?'payFeedPromotion':'createBatchPayFeedPromotionTask';
  let response;
  try{
    response=await page.waitForResponse(r=>{
      const url=new URL(r.url()),request=r.request();
      if(url.origin!==origin||!url.pathname.endsWith('/'+api)||request.method()!=='POST')return false;
      try{
        const body=request.postDataJSON(),req=body?.req??body;
        const actual=orderIds.length===1?[req?.promotionId]:req?.payReqs?.map(o=>o?.promotionId);
        return Array.isArray(actual)&&same(actual,orderIds);
      }catch{return false}
    },{timeout:10000});
  }catch(e){return {kind:e.name==='TimeoutError'?'timeout':'interrupted'}}
  const http=response.status();
  let json;
  try{json=await response.json()}catch{return {kind:response.ok()?'unreadable':'http_error',http}}
  const data=json?.data;
  const layers=[json,json?.baseResp,json?.base_resp,data,data?.baseResp,data?.base_resp,data?.resp,data?.resp?.baseResp,data?.resp?.base_resp].filter(Boolean);
  const codes=layers.flatMap(o=>[o.errcode,o.errCode,o.err_code,o.ret]).filter(v=>typeof v==='number'||typeof v==='string'&&v!=='');
  const failed=codes.find(v=>String(v)!=='0');
  const rawCode=failed??codes[0];
  const code=/^-?\d{1,10}$/.test(String(rawCode))?String(rawCode):undefined;
  const info={http,...(code!==undefined?{platformCode:code}:{})};
  if(failed!==undefined){
    // Only categorical public reasons leave the cashier. Provider text can contain SDK credentials or personal data.
    const message=layers.flatMap(o=>[o.errmsg,o.errMsg,o.err_msg,o.retMsg,o.message]).filter(s=>typeof s==='string').join(' ');
    const reasons=[
      [/余额不足|余额不够|insufficient (balance|funds)|not.?enough/i,'余额不足'],
      [/超出.{0,5}限额|额度不足|超过.{0,5}额度|quota exceeded/i,'超出支付额度'],
      [/优惠券.{0,8}(失效|过期|不可用|已使用)/,'优惠券不可用'],
      [/已经?支付|重复支付|already paid/i,'订单已支付或重复支付'],
      [/订单.{0,8}(关闭|取消|过期)/,'订单已关闭或过期'],
      [/未登录|登录.{0,4}(失效|过期)|登录态失效/,'登录状态失效'],
      [/余额支付.{0,6}(关闭|不可用)|支付权限不足/,'支付方式或权限受限'],
      [/系统繁忙|系统忙|system busy/i,'系统繁忙'],
    ];
    return {kind:'rejected',...info,reason:reasons.find(([pattern])=>pattern.test(message))?.[1]};
  }
  if(!response.ok())return {kind:'http_error',...info};
  return {kind:data&&typeof data==='object'?'acknowledged':'unreadable',...info};
}
function paymentReplySummary(reply){
  const labels={rejected:'官网返回付款拒绝',http_error:'官网付款接口返回 HTTP 错误',timeout:'等待对应新单的支付响应超时',interrupted:'支付响应读取中断',unreadable:'官网支付响应无法解析',acknowledged:'官网已返回支付请求响应'};
  return [labels[reply.kind],reply.http!=null?'HTTP '+reply.http:null,reply.platformCode!=null?'官网业务码 '+reply.platformCode:null,reply.reason].filter(Boolean).join(' · ');
}
async function openBatchSelection(page,ids){
  const button=page.getByText('批量支付',{exact:true}).filter({visible:true});
  requireMatch(await button.count()===1,'官网目前未提供批量支付入口，请复核订单是否仍待支付');await button.click();
  const dialog=page.locator('.finder-ui-desktop-dialog:visible').filter({hasText:'批量支付订单'});await dialog.waitFor();
  await selectBatchRows(dialog,ids);
  return dialog;
}
async function showBatch(drafts){
  const ids=batchIds(drafts);
  requireMatch(ids.length>=2&&drafts.every(d=>d.accountId===drafts[0].accountId&&d.review?.discount===0&&reviewedCash(d).discount===0),'官网批量付款只支持至少两笔已核实无优惠的现金新单');
  return withPage(drafts[0].account,async check=>{
    const ctx=check.context();
    for(const d of drafts)await readPaymentQuote(check,d);
    const operator=embedded.enabled()?await embedded.operator(ctx):null, matches=[];
    const opened={embedded:true,action:'showSite',message:'请在应用内官网核对本批订单及金额。'};
    for(const tab of ctx.pages()){
      if(tab.url().split(/[?#]/)[0]!==root+'order-list')continue;
      const dialog=tab.locator('.finder-ui-desktop-dialog:visible').filter({hasText:'批量支付订单'});
      if(await dialog.count()!==1||!same(await checkedIds(dialog),ids))continue;
      if(tab===operator)return opened;
      if(!operator || await tab.evaluate(()=>window.__weixinPromoteWorkerTab===true))matches.push(tab);
    }
    requireMatch(matches.length===1,'没有找到唯一对应的已选批次标签');
    if(!operator){await matches[0].bringToFront();return true;}
    const current=new URL(operator.url());
    requireMatch(current.origin===origin && ['home','order-list','short-video/detail','data-analysis'].some(route=>current.pathname==='/promote/pages/platform/'+route),'请先在应用内官网保存当前表单并返回首页或订单管理，再查看本批订单');
    requireMatch(!await operator.locator('.finder-ui-desktop-dialog:visible,[role=dialog]:visible').count(),'请先在应用内官网处理当前对话框，再查看本批订单');
    if(current.pathname!=='/promote/pages/platform/order-list'||current.searchParams.get('tab')!=='standard')
      await operator.goto(root+'order-list?tab=standard',{waitUntil:'domcontentloaded'});
    requireMatch(operator.url().split(/[?#]/)[0]===root+'order-list','请在应用内官网重新扫码后再核对此批订单');
    // These trusted Chromium input events reproduce the reviewed selection; they are not human demonstrations.
    await operator.evaluate(()=>window.__weixinPromoteWorkerTab=true);
    try {await openBatchSelection(operator,ids);}
    finally {await operator.evaluate(()=>delete window.__weixinPromoteWorkerTab).catch(()=>{});}
    return opened;
  },{accountId:drafts[0].accountId});
}
async function listStatus(page,id){
  return (await listStatuses(page,[id]))[0].status;
}
async function listStatuses(page,ids){
  requireMatch(ids.length&&ids.every(validId)&&new Set(ids).size===ids.length,'新单状态查询的编号不完整或重复');
  let report;
  try{report=await readData(page,{report:'orders',id:ids.join(',')});}
  catch(e){if(e.code==='ORDER_TABLE_PENDING'||(page.url().split('?')[0]===root+'order-list'&&(e.name==='TimeoutError'||/未收到完整报表数据/.test(e.message))))e.code='STATUS_READ_PENDING';throw e;}
  requireMatch(!report.columns||['订单信息','订单状态'].every(k=>report.columns.includes(k)),'官网订单表缺少订单编号或状态展示项');
  const matches=new Map();
  for(const row of report.rows){
    const id=rowId(row['订单信息']||'');
    requireMatch(ids.includes(id)&&!matches.has(id),'官网状态表存在重复或范围外的新单编号，请核对本批');
    matches.set(id,row['订单状态']);
  }
  requireMatch(!report.notices?.some(note=>note.includes('重复')),'官网状态表返回了重复的新单，不能结算');
  requireMatch(report.platformTotal==null||report.platformTotal<=ids.length,'官网状态表返回超过本批范围的订单，不能结算');
  const missing=ids.filter(id=>!matches.get(id));
  if(!report.complete||missing.length)throw Object.assign(Error('官网尚未完整返回新单状态：'+(missing.length?missing:ids).join('、')),{code:'STATUS_READ_PENDING'});
  return ids.map(orderId=>({orderId,status:matches.get(orderId)}));
}
async function paymentStatus(draft){
  const id=draft.orderId||draft.newOrderId;requireMatch(validId(id),'缺少已核对的新单编号');
  return withPage(draft.account,async page=>{
    const status=await listStatus(page,id);
    const info=verifyOrder(draft,await detail(page,id));
    const result={orderId:id,status,cashDue:receiptCash(info),voucherCount:Array.isArray(info.voucherInfos)?info.voucherInfos.length:null};
    if(status==='已取消 - 未支付关单'){
      const closed=await page.waitForFunction(()=>/订单已取消\s*[-－]?\s*未支付关单/.test(document.body.innerText),null,{timeout:16000}).then(()=>true,()=>false);
      if(closed&&
        !await page.getByRole('button',{name:/^(?:免验证提交|提交|去支付)$/}).filter({visible:true}).count()){
        const proof=closedUnpaidReceipt(info,id);
        if(proof)result.closedUnpaid={...proof,accountId:draft.accountId,sourceId:draft.sourceId,closedAt:new Date().toISOString()};
      }
    }
    return result;
  },{accountId:draft.accountId});
}
function closedUnpaidReceipt(info,id){
  const p=info?.paymentInfo,c=p?.cashInfo;
  if(!validId(id)||info?.promotionId!==id||info.status!==4||p?.payStatus!==false||!c||
    [p.paidWecoinAmount,c.preauthAmountInCents,c.deductAmountInCents,c.refundAmountInCents].some(value=>centsField(value)!==0))return null;
  return {orderId:id,payStatus:false,preauthCents:0,deductCents:0,refundCents:0,paidWecoin:0,
    cashDueCents:centsField(c.payAmountInCents),voucherCents:centsField(p.paidVoucherAmountInCents),refundVoucherCents:centsField(p.refundVoucherAmountInCents)};
}
const cashMethod='官网现金余额免扫码支付';
const paidStatus=status=>['审核中','待加热','加热中','已支付','支付成功','待投放','投放中','已完成','已结束 - 达到最大加热时长','已结束 - 消耗完成'].includes(status);
function cashQuote(order,price){
  if(!price)return '官网尚未返回与该新单编号匹配的应付报价';
  const info=price?.priceInfo,fee=info?.payDetail,asset=info?.billBaseInfo;
  if(!info||!fee||asset?.currencyType!==10000||asset.currencyName!=='现金余额'||(fee.isQuickPay!=null&&typeof fee.isQuickPay!=='boolean'))
    return '官网未明确当前现金支付方式或免验证选项';
  const cash=centsField(fee.needPayAmountInCents),discount=order.discount??0;
  if(cash===null||cash!==order.cents)return '官网现金应付与核对单不同，请重新核对优惠券及金额';
  if(order.cents>0&&fee.isBalanceSufficient!==true)return '现金余额不足或官网要求充值，请在官网另行处理';
  if(info.deductionInfo!=null&&!Array.isArray(info.deductionInfo))return '优惠抵扣明细不完整';
  const deductions=info.deductionInfo||[];
  let sum=0;
  for(const d of deductions){
    const v=centsField(d?.deductionAmountInCents);
    if(v===null)return '优惠或混合抵扣的金额无法核验';
    if(v>0){
      const label=[d.deductionName,d.deductionTypeName,d.name,d.title].filter(s=>typeof s==='string').join(' ');
      if((label&&(!/优惠券|抵扣券|代金券/.test(label)||/余额|微信豆|积分|混合/.test(label)))||(!label&&!order.hasVoucher))return '存在优惠券之外的混合抵扣，需另行核对';
      sum+=v;
    }
  }
  // Some portal responses only include the final price. The order detail and signed form independently bind the exact net cash.
  if(deductions.length&&sum!==discount)return '优惠券或混合抵扣与已核对金额不同';
  return null;
}
function cashBalance(wallet){
  const rows=wallet?.userWalletInfo?.currencies?.filter(c=>c.currencyType===10000);
  return rows?.length===1?centsField(rows[0].balance):null;
}
function batchMode(co,quota,authors,cents){
  if(mustScan(co,quota))return 'qr';
  if(!Array.isArray(co?.coAuthors)||!quota||!authors.length||authors.some(a=>!a)||co.totalCount==null||Number(co.totalCount)!==co.coAuthors.length)return 'unknown';
  const used=Number(quota.usedQuota),limit=Number(quota.totalQuota);
  if(typeof quota.quotaUnlimited!=='boolean'||(!quota.quotaUnlimited&&(!Number.isSafeInteger(used)||!Number.isSafeInteger(limit)||quota.usedQuota==null||quota.totalQuota==null)))return 'unknown';
  const amount=cents/10; // Official batch selection totals cash cents as WeCoin units (one unit equals ten cents).
  if(!quota.quotaUnlimited&&limit-used<amount)return 'qr';
  for(const author of new Set(authors)){
    const matches=co.coAuthors.filter(x=>x.exportUsername===author&&x.expireFlag===0);
    if(!matches.length)return 'qr';
    if(matches.length!==1)return 'unknown';
    const a=matches[0];
    if(a.quotaUnlimited===true)continue;
    if(a.quotaUnlimited!==false||a.totalQuota==null||!Number.isSafeInteger(Number(a.totalQuota)))return 'unknown';
    if(Number(a.totalQuota)<amount)return 'qr';
  }
  return 'authorization';
}
async function readPaymentQuote(page,draft){
  const expected=reviewedCash(draft),id=draft.orderId,quote=readMode(page,'inquiryPromotionPrice',id);
  const info=verifyOrder(draft,await detail(page,id));
  verifyCashDetail(info,expected);
  const reason=cashQuote({...expected,hasVoucher:!!info.voucherInfos?.length},await quote);requireMatch(!reason,reason);return true;
}
async function verifyPaymentQuote(draft){
  return withPage(draft.account,page=>readPaymentQuote(page,draft),{accountId:draft.accountId});
}
const cachedGroups=new Map();
function invalidateCodes(id){
  for(const [key,code] of cachedGroups)if(code.orderIds.includes(id))cachedGroups.delete(key);
}
async function settleGroup(drafts,{authorize,authorizeAutomatically,acceptQuote,blocked,liveCodes,onProgress,qrTimeoutMs,context}={}){
  const ids=batchIds(drafts),statuses=[],pending=[];
  const controller=new AbortController(),{signal}=controller;
  const qrLimit=Number.isFinite(qrTimeoutMs)&&qrTimeoutMs>0?Math.min(30000,qrTimeoutMs):30000;
  let step='verify_orders',label='',currentIds=ids,timer,rejectDeadline;
  const deadline=new Promise((_,reject)=>{rejectDeadline=reject;});
  const timedOut=limit=>{
    const code={verify_orders:'STATUS_READ_PENDING',await_qr:'PAY_QR_NOT_VERIFIED',verify_debit:'PAY_DEBIT_RECEIPT_PENDING'}[step]||'PAY_'+step.toUpperCase()+'_TIMEOUT';
    const reason=step==='await_qr'?'尚未取得可核验的二维码原图及取码回执':step==='verify_debit'?'余额付款回执待回读，本次扣款保持锁定':'官网未完整返回这一步的数据';
    return Object.assign(Error(label+'超时'+(limit?'（'+Math.ceil(limit/1000)+' 秒）':'')+'：'+reason+'。新单 '+currentIds.join('、')),{code});
  };
  const progress=(next,text,orderIds=ids)=>{
    signal.throwIfAborted();step=next;label=text;currentIds=orderIds;clearTimeout(timer);
    const limit=next==='await_qr'?qrLimit:['verify_account','verify_debit'].includes(next)?120000:next==='verify_orders'?90000:45000;
    timer=setTimeout(()=>{
      const error=timedOut(limit);
      controller.abort(error);rejectDeadline(error);
    },limit);timer.unref();
    onProgress?.(next,label,orderIds);
  };
  const result=(kind,message,extra={})=>({kind,message,statuses,...(['unavailable','unknown'].includes(kind)?{code:'PAY_'+step.toUpperCase()}:{}),...extra});
  const read=()=>withPage(drafts[0].account,async(page,keep)=>{
    progress('verify_orders','正在核对新单编号和官网付款状态');
    statuses.push(...await listStatuses(page,ids));
    for(const {orderId,status} of statuses)if(status!=='待支付')invalidateCodes(orderId);
    for(const [index,d] of drafts.entries()){
      const id=ids[index],status=statuses[index].status;
      progress('verify_quote','正在核对官网逐单应付金额与抵扣',[id]);
      // A pending order detail automatically prepares checkout; the shared worker blocks automatic clicks and payment requests.
      const quote= status==='待支付'?readMode(page,'inquiryPromotionPrice',id):null;
      const verified=await detail(page,id);const info=verifyOrder(d,verified);

      if(paidStatus(status))continue;
      if(status!=='待支付')return result('unknown','订单 '+id+' 的官网状态为「'+status+'」，本次没有发起扣款');
      if(blocked?.(id))return result('unknown','订单 '+id+' 上次免扫扣款结果待回读，请在官网核实。重复请求仅查询状态',{code:'PAY_DEBIT_RECEIPT_PENDING'});
      const order={id,authors:verified.authors,hasVoucher:!!info.voucherInfos?.length,...reviewedCash(d)};
      const price=await quote;
      refreshAuthorizedQuote(d,info,price,order,acceptQuote);
      try{verifyCashDetail(info,order);}catch(e){invalidateCodes(id);return result('unavailable',id+' '+e.message);}
      const why=cashQuote(order,price);
      if(why){invalidateCodes(id);return result('unavailable',id+' '+why,price?{}:{code:'PAY_QUOTE_PENDING'});}
      if(order.cents===0)return result('unknown','订单 '+id+' 官网现金应付为零，状态仍为待支付；等待官网回执，本次没有发起付款');
      pending.push(order);
    }
    if(!pending.length)return result('paid','官网已回读本批全部订单均已进入支付后状态，无需再次付款');
    const orderIds=pending.map(p=>p.id),total=pending.reduce((sum,x)=>sum+x.cents,0);
    if(pending.length>1&&pending.some(p=>p.discount!==0||p.cents!==p.budget))
      return result('unavailable','优惠条件已更新，正在按最新实际应付重新分组',{code:'PAY_QUOTE_UPDATED'});
    const paymentType=pending.length>1?'cash-batch':pending[0].discount>0?'coupon-single':'cash-single';
    const footer={orderIds,amount:total/100,budget:pending.reduce((sum,o)=>sum+o.budget,0)/100,discount:pending.reduce((sum,o)=>sum+o.discount,0)/100,cashDue:total/100,paymentType,method:cashMethod,items:pending.map(({id,budget,discount,cents})=>({orderId:id,budget:budget/100,discount:discount/100,amount:cents/100}))};
    const cacheId=JSON.stringify([drafts[0].account,drafts[0].accountId,footer.items.slice().sort((a,b)=>a.orderId.localeCompare(b.orderId))]);
    let issuedAt;
    const qrResult=({image,needsQuickPayConsent},message)=>{
      const code={image,amount:footer.amount,orderIds,budget:footer.budget,discount:footer.discount,paymentType,issuedAt,expiresAt:issuedAt+120000};
      if(needsQuickPayConsent)code.needsQuickPayConsent=true;
      if(drafts[0].accountId){
        cachedGroups.set(cacheId,code);
        setTimeout(()=>{if(cachedGroups.get(cacheId)===code)cachedGroups.delete(cacheId);},Math.max(0,code.expiresAt-Date.now())).unref();
      }
      keep(Math.max(1,code.expiresAt-Date.now()+5000));return result('qr',message,{...footer,method:'微信扫码支付',codes:[code]});
    };
    const existing=cachedGroups.get(cacheId),validCached=()=>existing?.expiresAt>Date.now();
    let reservedCode=false;
    if(liveCodes!==undefined||authorizeAutomatically){
      const active=[...cachedGroups].filter(([key,code])=>{
        const [account,accountId]=JSON.parse(key);
        return account===drafts[0].account&&accountId===drafts[0].accountId&&code.expiresAt>Date.now();
      }).map(([,code])=>code);
      const held=[...(liveCodes||[]),...active].filter(code=>code.orderIds.some(id=>orderIds.includes(id)));
      if(held.length){
        const exact=held.every(code=>same(code.orderIds,orderIds));
        if(!authorize&&exact&&validCached())
          return result('qr','官网报价与待付编号已重新核对，沿用本组付款码',{...footer,method:'微信扫码支付',codes:[existing]});
        if(!exact||authorize||held.some(code=>!(new Date(code.expiresAt).getTime()<=Date.now())))
          return result('unavailable','已有付款码覆盖部分或全部订单；需先核实原码失效或官网确认已付款',footer);
        reservedCode=true;
      }
    }
    let mode,button,batchDialog;
    progress('cashier_method','正在读取官网收银台支持的付款方式',orderIds);
    if(pending.length===1){
      const order=pending[0];
      // A preceding paid row can have changed the page. A fresh quote also covers changes since the initial read.
      const live=readMode(page,'inquiryPromotionPrice',order.id),current=await detail(page,order.id);
      const price=await live;
      const d=drafts.find(row=>row.orderId===order.id);
      if(refreshAuthorizedQuote(d,verifyOrder(d,current),price,order,acceptQuote))
        return result('unavailable','官网券额已变更，正在按已核实的最新金额办理',{code:'PAY_QUOTE_UPDATED'});
      try{verifyCashDetail(current.info,order);}catch(e){return result('unavailable',e.message);}
      const why=cashQuote(order,price);if(why)return result('unavailable',why,price?{}:{code:'PAY_QUOTE_PENDING'});
      mode=price.priceInfo.payDetail.isQuickPay?'authorization':'qr';
      if(mode==='authorization'&&authorizeAutomatically){
        const scan=page.getByRole('button',{name:/^(提交|微信扫码支付|扫码支付)$/}).filter({visible:true});
        const count=await scan.count();
        if(count>1)return result('unavailable','官网同时显示多个扫码入口，需核对本单付款方式');
        if(count===1&&await scan.isEnabled()){mode='qr';button=scan;}
      }
      button||=page.getByRole('button',{name:mode==='authorization'?'免验证提交':'提交',exact:true}).filter({visible:true});
    } else {
      const metadata=Promise.all(['batchGetPromoteCoAuthors','promoteGetSecretFreeQuota','inquiryUserWalletInfo'].map(k=>readMode(page,k)));
      await readData(page,{report:'orders',maxPages:1});
      const dialog=batchDialog=await openBatchSelection(page,orderIds);
      const [co,quota,wallet]=await metadata,cash=cashBalance(wallet);
      if(cash===null||cash<total)return result('unavailable','官网现金余额不足以覆盖本批或余额未核实，未发起充值或付款');
      mode=batchMode(co,quota,pending.flatMap(o=>o.authors),total);
      if(mode==='unknown'||mode!==batchMode(co,quota,pending.flatMap(o=>o.authors),pending.reduce((n,o)=>n+o.budget,0)))
        return result('unavailable','官网免验证额度、优惠前后金额对应的付款方式或合作作者范围无法核实');
      button=dialog.getByRole('button',{name:'去支付',exact:true});
    }
    if(await button.count()!==1||!await button.isEnabled())return result('unavailable','官网结算按钮与已核验的支付方式不一致');
    if(batchDialog){
      // The site may close the picker on checkout. Capture one live selection with each ID and its displayed amount before clicking.
      const rows=await checkedRows(batchDialog),expected=new Map(pending.map(o=>[o.id,o.cents]));
      if(!same(rows.map(r=>r.id),orderIds)||rows.some(r=>!cashDisplayed(r.amount,expected.get(r.id))))
        return result('unavailable','官网批付列表的勾选范围或逐笔应付现金已变化，请重新核对');
    }
    if(!authorize&&mode==='qr'&&validCached())return result('qr','官网报价与待付编号已重新核对，沿用本组有效付款码',{...footer,method:'微信扫码支付',codes:[existing]});
    for(const id of orderIds)invalidateCodes(id);
    let automaticDebit=false;
    if(mode==='authorization'&&!authorize){
      if(!authorizeAutomatically)return result('authorization','官网支持从现金余额直接支付，请核对金额和这批订单',footer);
      if(reservedCode)return result('unavailable','本组已有付款码，官网当前仅提供免扫码付款；需先核实原付款码状态',footer);
      signal.throwIfAborted();automaticDebit=await authorizeAutomatically(footer);
      if(!automaticDebit)return result('unavailable',footer.discount>0?'该券单的官网收银台仅提供余额付款，没有返回扫码选项。可到官网打开该新单单独付款。':'官网仅提供余额付款，当前缺少本笔对应的余额付款授权。',
        {...footer,code:footer.discount>0?'PAY_COUPON_BALANCE_ONLY':'PAY_BALANCE_AUTH_REQUIRED'});
    }
    if(authorize){
      if(mode!=='authorization')return result('unavailable','官网付款条件已变化，请重新核对付款方式');
      signal.throwIfAborted();await authorize(footer); // Persist the one-use claim before any debit click.
    }
    progress(mode==='qr'?'await_qr':'verify_debit',mode==='qr'?'正在获取官网付款二维码':'正在核对本次余额付款回执',orderIds);
    await require('../payment-guard.cjs').allowOnce(page,orderIds,mode,(event,message)=>{
      const allowed=event==='request'||event==='frame';
      onProgress?.('payment_guard',message,orderIds,{state:allowed?'working':'error',code:allowed?undefined:'PAY_LOCAL_'+event.toUpperCase(),message});
    });
    const images=[];
    page.on('response',response=>{
      if(response.ok()&&response.request().resourceType()==='image'){
        images.push(response);if(images.length>16)images.shift();
      }
    });
    const receipt=readPaymentReply(page,orderIds).then(reply=>{
      const code=reply.kind==='acknowledged'?undefined:'PAY_RESPONSE_'+reply.kind.toUpperCase();
      onProgress?.('payment_response',mode==='qr'?'收到官网取码响应记录':'收到官网余额付款响应记录',orderIds,
        {state:reply.kind==='rejected'?'error':'waiting',code,message:paymentReplySummary(reply),receipt:{...reply,method:mode}});
      return reply.kind==='acknowledged';
    });
    // The click can fail before its response waiter settles.
    void receipt.catch(()=>{});
    const cashierProof=async()=>{
      if(!await receipt)return false;
      if(orderIds.length===1)return detailShowsDue(page,orderIds[0],total);
      const current=new URL(page.url());
      return !!batchDialog&&current.origin===origin&&current.pathname==='/promote/pages/platform/order-list';
    };
    issuedAt=Date.now();
    signal.throwIfAborted();
    await button.click({timeout:8000});
    if(mode==='qr'){
      try{
        const image=await locateCode(page,total,qrLimit,{cashierProof,receipt,images,signal});
        signal.throwIfAborted();return qrResult(image,(orderIds.length===1?'单笔':'合并')+'付款码已核对，等待手机微信确认');
      }
      catch(error){return result('unknown',error.message,{...footer,code:'PAY_QR_NOT_VERIFIED'});}
    }
    // A financial click is never retried. The official list must show post-payment state for each order.
    keep(125000);
    const acknowledged=await receipt;
    progress('verify_debit',acknowledged?'官网收银台已响应，正在核对是否支付成功':'付款请求回执尚未取得，正在按原新单号核对',orderIds);
    if(acknowledged){
      const early=await locateCode(page,total,Math.min(qrLimit,8000),{manualFallback:true,cashierProof,receipt,images,signal}).catch(()=>null);
      if(early?.needsQuickPayConsent)return qrResult(early,'官网提示本次提交需授权开启免验证，请本人使用微信扫码确认支付');
    }
    const verify=await backgroundPage(page.context());
    const abortVerify=()=>void verify.close().catch(()=>{});
    signal.addEventListener('abort',abortVerify,{once:true});
    try{
      signal.throwIfAborted();
      if(drafts[0].accountId){
        const who=await require('./account-id.cjs').readAccountIdentity(verify,{accountInfoOnly:true});
        requireMatch(who.name===drafts[0].account&&who.id===drafts[0].accountId,'回读付款时官网账号已变化');
      }else await identity(verify,drafts[0].account);
      for(let attempt=0;attempt<2;attempt++){
        const pending=orderIds.filter(id=>!paidStatus(statuses.find(o=>o.orderId===id)?.status));
        if(pending.length)for(const row of await listStatuses(verify,pending))statuses.find(o=>o.orderId===row.orderId).status=row.status;
        if(statuses.every(o=>paidStatus(o.status)))return result('paid','本批订单已回读为支付后状态',footer);
        if(!attempt)await verify.waitForTimeout(1600);
      }
    } finally {signal.removeEventListener('abort',abortVerify);await verify.close().catch(()=>{});}
    if(statuses.filter(o=>orderIds.includes(o.orderId)).every(o=>o.status==='待支付')){
      const image=await locateCode(page,total,1400,{manualFallback:true,cashierProof,receipt,images,signal}).catch(()=>null);
      if(image){signal.throwIfAborted();return qrResult(image,'官网仍要求微信扫码，请核对本批金额');}
    }
    return result('unknown','官网尚未逐笔确认支付完成，请稍后回读；本批免扫码扣款已锁定',footer);
  },{signal,accountId:drafts[0].accountId,context});
  try{
    progress('verify_account','正在打开后台官网并核对企业及加热账号');
    return await Promise.race([read(),deadline]);
  }catch(error){
    const timeout=signal.reason||(!error.code&&error.name==='TimeoutError'&&timedOut());
    if(!timeout)throw error;
    if(timeout.code==='STATUS_READ_PENDING')throw timeout;
    return result(step==='await_qr'||step==='verify_debit'?'unknown':'unavailable',timeout.message,{code:timeout.code});
  }finally{clearTimeout(timer);}
}
async function settlement(drafts,{authorize,authorizeAutomatically,acceptQuote,authorizedOrderIds,blocked,liveCodes,onProgress,qrTimeoutMs,context}={}){
  const ids=batchIds(drafts),owner=drafts[0].accountId,cash=[],groups=[],invalid=new Map();
  requireMatch(drafts.every(d=>d.accountId===owner),'所选订单的官网加热账号身份不一致');
  for(const [key,code] of cachedGroups)if(code.expiresAt<=Date.now())cachedGroups.delete(key);
  for(const d of drafts){
    // Older signed reviews permitted only full cash. settleGroup verifies the current official cash amount and absence of deductions again.
    try{if(reviewedCash(d).discount>0||authorizeAutomatically&&blocked?.(d.orderId))groups.push([d]);else cash.push(d);}
    catch(e){groups.push([d]);invalid.set(d.orderId,e.message);}
  }
  if(cash.length)groups.push(cash);
  if(authorize){
    const targets=authorizedOrderIds||(groups.length===1?ids:null);
    requireMatch(Array.isArray(targets)&&targets.length&&new Set(targets).size===targets.length&&targets.every(id=>ids.includes(id)),'免扫码授权须限定到一组明确的官网新单');
    const selected=drafts.filter(d=>targets.includes(d.orderId));
    requireMatch(selected.length===1||selected.every(d=>reviewedCash(d).discount===0),'免扫码不能将有券原单与其他原单合并');
    // Other groups can have live QR codes; confirming one grant never operates their buttons.
    return settleGroup(selected,{authorize,blocked,liveCodes,onProgress,qrTimeoutMs,context});
  }
  const options={authorizeAutomatically,acceptQuote,blocked,liveCodes,onProgress,qrTimeoutMs,context};
  if(groups.length===1&&!invalid.size){
    const group=await settleGroup(groups[0],options);
    if(group.code==='PAY_QUOTE_UPDATED'&&acceptQuote)return settlement(drafts,{...options,acceptQuote:undefined});
    return group;
  }
  const outcomes=[];
  for(const rows of groups){
    const missing=invalid.get(rows[0].orderId);
    if(missing){outcomes.push({kind:'unavailable',paymentType:'unknown',message:missing,orderIds:[rows[0].orderId],statuses:[],unverifiedIds:[rows[0].orderId]});continue;}
    const fallback=rows.length>1?'cash-batch':reviewedCash(rows[0]).discount>0?'coupon-single':'cash-single';
    try{
      const q=await settleGroup(rows,options);
      if(q.code==='PAY_QUOTE_UPDATED'&&acceptQuote&&rows.length>1){
        const vouchers=rows.filter(d=>reviewedCash(d).discount>0);
        if(vouchers.length){
          // The cashier re-priced this group before any payment click. Only repartition its own IDs.
          const fullCash=rows.filter(d=>!vouchers.includes(d));
          groups.push(...vouchers.map(d=>[d]));if(fullCash.length)groups.push(fullCash);
          continue;
        }
      }
      outcomes.push({paymentType:fallback,orderIds:rows.map(d=>d.orderId),...q});
    }catch(e){
      outcomes.push({paymentType:fallback,orderIds:rows.map(d=>d.orderId),kind:'unavailable',code:e.code||'PAY_GROUP_CHECK',message:String(e.message).split('\n')[0],statuses:[],unverifiedIds:rows.map(d=>d.orderId),retryableStatus:e.code==='STATUS_READ_PENDING'});
    }
  }
  for(const r of outcomes){
    if(r.kind==='qr'&&r.codes.some(c=>c.expiresAt<=Date.now())){r.kind='unavailable';delete r.codes;r.code='PAY_QR_EXPIRED';r.message='该组付款码已过期，需重新核验获取';}
  }
  const pendingGroups=outcomes.map(({orderIds,kind,paymentType,message,code,amount,budget,discount,items,unverifiedIds,retryableStatus})=>({orderIds,kind,paymentType,message,code,amount,budget,discount,items,unverifiedIds,retryableStatus}));
  const statuses=outcomes.flatMap(r=>r.statuses),scan=outcomes.filter(r=>r.kind==='qr'),auth=outcomes.find(r=>r.kind==='authorization');
  const authorizationQuote=auth?{orderIds:auth.orderIds,amount:auth.amount,cashDue:auth.cashDue,budget:auth.budget,discount:auth.discount,items:auth.items,method:auth.method,paymentType:auth.paymentType}:undefined;
  if(scan.length){
    const total=k=>scan.reduce((sum,r)=>sum+Math.round(r[k]*100),0)/100;
    return {kind:'qr',codes:scan.flatMap(r=>r.codes),orderIds:scan.flatMap(r=>r.orderIds),items:scan.flatMap(r=>r.items),budget:total('budget'),discount:total('discount'),cashDue:total('amount'),amount:total('amount'),method:'微信扫码支付',message:'本次有 '+scan.length+' 张官网付款码，各组按实际应付分别核对',statuses,pendingGroups,authorizationQuote};
  }
  if(auth)return {...auth,statuses,pendingGroups,authorizationQuote};
  const paid=outcomes.every(r=>r.kind==='paid');
  return {kind:paid?'paid':'unavailable',message:paid?'所选订单均已回读为支付后状态':'未取得付款码，请查看各组官网回执',statuses,pendingGroups};
}
const batchPay=settlement;
module.exports={captureOrderScreenshot,settlement,readPaymentReply,paymentReplySummary,cloneSelection,openClone,refreshAuthorizedQuote,reviewedCash,verifyPaymentQuote,cashQuote,cashBalance,batchMode,paidStatus,prefill,recheck,paymentStatus,mustScan,showBatch,submit,reconcile,batchPay,orderName,legacyQuoteName,verifyOrder,batchIds,selectBatchRows,cashDisplayed};
