'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { backgroundPage,writeNewFile } = require('./promote.cjs');
const { targetId } = require('./embedded-browser.cjs');

const {coverSelector,checkStart}=require('./plan.cjs');
const directory = process.env.WX_REVIEW_DIR || (process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'WeixinPromoteReviews')
  : path.join(os.homedir(), 'Library/Application Support/WeixinPromoteReviews'));
const home = 'https://channels.weixin.qq.com/promote/pages/platform/home';
const formUrl = 'https://channels.weixin.qq.com/promote/pages/platform/create-order';
const digest = value => createHash('sha256').update(value).digest('hex');
const receiptId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const reviewError=(message,code='STALE_REVIEW')=>Object.assign(Error(message),{code});

// This runs in the reviewed tab. The final comparison and native click take place
// in one browser task so a changed form cannot slip between the check and the click.
function inspectForm({ coverSelector, url, action, expected, expiresAt, expectedAccount }) {
  const visible = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const form = document.querySelector('#container-wrap');
  if (location.origin + location.pathname !== url || !visible(form)) throw Error('原加热表单已离开');
  if ([...document.querySelectorAll('.finder-ui-desktop-dialog__wrp,[role="dialog"]')].some(visible)) throw Error('表单有待处理的弹窗');
  const one = (items, reason) => {
    if (items.length !== 1) throw Error(reason);
    return items[0];
  };
  const pending = reason => {
    if (action) throw Error(reason);
    return {quoteReady:false, pending:reason};
  };
  const labels = [...form.querySelectorAll('label')].filter(visible);
  const checkedLabels = labels.filter(e => e.querySelector('input[type="radio"]:checked')).map(e => e.innerText.trim());
  if (!['短视频','标准订单','现金','预先扣费'].every(x => checkedLabels.includes(x))) throw Error('当前只支持现金预先扣费的标准短视频表单');
  const text = form.innerText;
  const selected = Number(text.match(/已选择\s*(\d+)\s*个视频/)?.[1]);
  const receipt = one([...form.querySelectorAll('.w-full.text-right')].filter(e=>visible(e) && e.innerText.trim().startsWith('订单预算')), '未识别官网预算汇总');
  if (receipt.innerText.includes('计算中')) return pending('官网仍在计算预算、优惠及现金应付');
  // OrderPaymentNew renders contractInfo from this quote as links in one TosCheckbox next to the bill.
  const card = receipt.parentElement;
  const button = one([...card.querySelectorAll('button')].filter(e=>visible(e) && ['提交','免验证提交'].includes(e.innerText.trim())), '未识别报价卡片的唯一提交按钮');
  const boxes = [...card.querySelectorAll(':scope > .tos-checkbox')].filter(visible);
  if (!boxes.length) return pending('官网报价卡片尚未显示本单协议');
  const box = one(boxes,'官网报价卡片出现多个协议控件，请核对');
  const checkbox = one([...box.querySelectorAll('input[type="checkbox"]')],'官网协议勾选框不明确');
  const terms = checkbox.closest('label');
  if (!visible(terms) || !box.contains(terms) || terms.control !== checkbox) throw Error('官网协议文字与勾选框未能对应');
  const links = [...terms.querySelectorAll('a')];
  if (!links.length || checkbox.disabled) return pending('官网协议正在加载');
  const agreements = links.map(a=>[a.innerText.trim(),a.href]);
  if (links.some((a,i)=>!visible(a)||!agreements[i][0]||!a.getAttribute('href')?.trim()||a.protocol!=='https:') ||
      terms.innerText.replace(/\s/g,'') !== ('我已阅读并同意'+agreements.map(([name])=>name).join('和')).replace(/\s/g,'')) {
    throw Error('官网协议的完整标题和链接未能逐项核实');
  }
  const amount='(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?';
  const cashBill=new RegExp('^订单预算[￥¥](?<budget>'+amount+')账户余额类型现金余额(?:优惠券(?<face>'+amount+')元优惠券[，,]抵扣-[￥¥](?<discount>'+amount+'))?需支付[￥¥](?<due>'+amount+')$');
  const bill=receipt.innerText.replace(/\s/g,'').match(cashBill)?.groups;
  const names = [...form.querySelectorAll('input[placeholder="输入订单名称"]')].filter(visible);
  const covers = [...form.querySelectorAll(coverSelector)].filter(visible).map(e=>e.getAttribute('src'));
  if (!selected || covers.length!==selected || covers.some(src=>!src)) throw Error('官网所选视频数量或封面不完整');
  if (names.length!==1) throw Error('请核对唯一的订单名称');
  if (!bill) throw Error('官网现金预算、优惠券或需支付金额未能逐项核实');
  const cents=value=>{
    const [whole,fraction='']=value.replaceAll(',','').split('.');
    return Number(whole+fraction.padEnd(2,'0'));
  };
  const budget=cents(bill.budget),discount=cents(bill.discount||'0'),due=cents(bill.due),face=cents(bill.face||'0');
  if(![budget,discount,due,face].every(Number.isSafeInteger)||budget<=0||discount>face||budget-discount!==due)
    throw Error('官网预算减去优惠券抵扣与现金应付不一致，请重新核对');
  // 官网查券时暂时只显示禁用的「不使用」，此时页脚会先报全额现金。
  const voucher = [...form.querySelectorAll('.voucher-select-radio')].filter(visible);
  const voucherText = voucher.length === 1 ? voucher[0].innerText : '';
  const quoteReady = !voucher.length || (/使用优惠|不使用\s*使用/.test(voucherText) &&
    /已(?:自动)?选择/.test(voucherText) === (discount > 0));
  if (action && !quoteReady) throw Error('官网仍在计算优惠和现金应付，请重新核对');
  const controls = [...form.querySelectorAll('input,select,textarea,[aria-selected],[aria-checked],[aria-pressed]')]
    .filter(e => e !== checkbox && !['hidden','password','file'].includes(e.type) && (visible(e) || visible(e.closest('label'))))
    .map(e => [e.tagName, e.type, e.name, e.value, e.checked, e.getAttribute('aria-selected'),e.getAttribute('aria-checked'),e.getAttribute('aria-pressed')]);
  const snapshot = JSON.stringify([performance.timeOrigin, location.href, text, controls, covers,agreements]);
  if (expected !== undefined && expected !== snapshot) throw Error('表单已改变，请重新核对');
  if (expiresAt && Date.now() >= expiresAt) throw Error('核对单已过期');
  const account = document.querySelector('.finder-ui-desktop-menu__footer .account-info .name, .finder-ui-desktop-menu__footer .common-menu-item .name')?.textContent.trim();
  if (account && expectedAccount && account !== expectedAccount) throw Error('表单所属企业与核对单不一致');
  if (action === 'accept') {
    if (!checkbox.checked) checkbox.click();
    if (!checkbox.checked) throw Error('官网协议未选中');
  }
  if (action === 'submit') {
    if (!checkbox.checked || button.matches(':disabled,[aria-disabled="true"],.finder-ui-desktop-btn_disabled')) throw Error('官网提交按钮尚未就绪');
    button.scrollIntoView({ block:'center', behavior:'instant' });
    const r = button.getBoundingClientRect();
    if (!button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) throw Error('提交按钮被遮挡');
    button.click();
    return;
  }
  const startInputs=[...form.querySelectorAll('input[placeholder="选择日期"]')].filter(visible);
  const startAt=startInputs.length===1?startInputs[0].value:startInputs.length?null:'当日审核通过后';
  return { snapshot, startAt, quoteReady, agreements, documentTime:performance.timeOrigin, account, covers, budget:budget/100, discount:discount/100, cashDue:due/100, name:names[0].value, terms:terms.innerText.trim() };
}

async function verifyAccount(context, expected, readUntil, accountId) {
  const identity = await backgroundPage(context,{readUntil});
  try {
    if(accountId){
      const current=await require('./desktop/account-id.cjs').readAccountIdentity(identity,{accountInfoOnly:true});
      if(current.id!==accountId||current.name!==expected)throw Error('官网企业或加热账号 ID 与核对单不一致');
      return;
    }
    await identity.goto(home,{waitUntil:'domcontentloaded'});
    const name = await require('./desktop/account-id.cjs').readPageAccount(identity);
    if (name.trim() !== expected || identity.url().split(/[?#]/)[0] !== home) throw Error('当前企业账户与核对单不一致');
  } finally { await identity.close(); }
}

async function saveReview(page, account, plan, dir = directory, readUntil, {persist=true}={}) {
  if (!account || plan.status !== 'ready' || plan.submitted !== false || plan.type !== '短视频' ||
      plan.orderType !== '标准订单' || plan.currency !== 'CNY' || !plan.author || !plan.videos?.length) {
    throw Error('仅完整核对的标准短视频计划可以生成提交核对单');
  }
  const deadline = Date.now() + 20000;
  let state, previous, stableSince;
  for (;;) {
    state = await page.evaluate(inspectForm, { coverSelector,url:formUrl, expectedAccount:account });
    if (!state.quoteReady || state.snapshot !== previous) stableSince = Date.now();
    else if (Date.now() - stableSince >= 750) break;
    if (Date.now() >= deadline) throw Error((state.pending||'官网优惠券和现金应付仍未稳定')+'，请稍后重新预填');
    previous = state.snapshot;
    await delay(200);
  }
  if (!state.account) await verifyAccount(page.context(), account, readUntil,plan.accountId);
  const coversMatch = JSON.stringify(state.covers.map(digest).sort()) === JSON.stringify(plan.videos.map(v=>v.coverHash).sort());
  if ((state.account && state.account !== account) || state.name !== plan.name || state.budget !== plan.budget || !coversMatch) {
    throw Error('官网账户、名称、预算或所选视频与计划核对结果不符');
  }
  const scheduled=plan.startAt&&plan.startAt!=='当日审核通过后'?plan.startAt:null;
  if(plan.startAt&&state.startAt!==plan.startAt)throw Error('核对单开始时间与当前官网不一致');
  if(scheduled)checkStart({startAt:scheduled});
  const expires=Math.min(Date.now()+30*60*1000,scheduled?Date.parse(scheduled.replace(' ','T')+':00+08:00'):Infinity);
  const review = { reviewId:randomUUID(), account, ...(plan.accountId?{accountId:plan.accountId}:{}), name:state.name, budget:state.budget, discount:state.discount, cashDue:state.cashDue, currency:'CNY',
    type:plan.type, orderType:plan.orderType, author:plan.author, videos:plan.videos, goal:plan.goal,
    hours:plan.hours, startAt:plan.startAt,bid:plan.bid, terms:state.terms, agreementFingerprint:digest(JSON.stringify(state.agreements)), expiresAt:new Date(expires).toISOString() };
  if(!persist)return review;
  const id = await targetId(page);
  const stored = { review, target:id, documentTime:state.documentTime, fingerprint:digest(state.snapshot),agreementFingerprint:review.agreementFingerprint };
  await fs.mkdir(dir, { recursive:true, mode:0o700 });
  await fs.writeFile(path.join(dir,review.reviewId+'.json'), JSON.stringify(stored), { flag:'wx', mode:0o600 });
  return review;
}

function claimFile(dir,stored){return path.join(dir,digest(stored.target+' '+stored.documentTime)+'.used');}
function receiptOrderId(url){
  const u=new URL(url),ids=u.searchParams.getAll('promotionId');
  return u.origin+u.pathname==='https://channels.weixin.qq.com/promote/pages/platform/short-video/detail'&&ids.length===1&&/^\d{10}_\d+$/.test(ids[0])?ids[0]:null;
}
async function storeReceivedId(dir,reviewId,orderId){
  const file=path.join(dir,reviewId+'.receipt');
  try{await writeNewFile(file,orderId);}
  catch(error){
    if(error.code!=='EEXIST')return; // The caller persists the official ID in the workbench as well.
    if(await fs.readFile(file,'utf8')!==orderId)throw Error('本次提交出现不同的官网新单编号，需核对原始回执');
  }
}
async function claimedOrderId(context,review,dir=directory){
  if(!receiptId.test(review?.reviewId||''))return null;
  let stored,claim;
  try{
    stored=JSON.parse(await fs.readFile(path.join(dir,review.reviewId+'.json'),'utf8'));
    claim=JSON.parse(await fs.readFile(claimFile(dir,stored),'utf8'));
  }catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(stored.review?.reviewId!==review.reviewId||stored.review.name!==review.name||stored.review.account!==review.account||
    stored.review.budget!==review.budget||claim.reviewId!==review.reviewId||!claim.claimedAt||claim.withdrawn)return null;
  try{
    const id=await fs.readFile(path.join(dir,review.reviewId+'.receipt'),'utf8');
    if(!/^\d{10}_\d+$/.test(id))throw Error('已保存的官网建单编号不完整');
    return id;
  }catch(error){if(error.code!=='ENOENT')throw error;}
  // The site can navigate after the submit response timed out. Read the same claimed tab without touching it.
  for(const page of context.pages()){
    const id=receiptOrderId(page.url());
    if(id&&await targetId(page).catch(()=>null)===stored.target&&receiptOrderId(page.url())===id){await storeReceivedId(dir,review.reviewId,id);return id;}
  }
  return null;
}
async function withdrawReview(review,dir=directory) {
  if(!receiptId.test(review?.reviewId||''))throw Error('核对单编号无效');
  const stored=JSON.parse(await fs.readFile(path.join(dir,review.reviewId+'.json'),'utf8'));
  if(stored.review?.reviewId!==review.reviewId||stored.review.account!==review.account||stored.review.name!==review.name||stored.review.budget!==review.budget||!stored.target||!Number.isFinite(stored.documentTime))throw Error('核对单与本次预填不一致');
  const file=claimFile(dir,stored);
  try{await fs.writeFile(file,JSON.stringify({reviewId:review.reviewId,withdrawn:true,withdrawnAt:new Date().toISOString()}),{flag:'wx',mode:0o600});}
  catch(e){
    if(e.code!=='EEXIST')throw e;
    const mark=JSON.parse(await fs.readFile(file,'utf8'));
    if(mark.reviewId!==review.reviewId||mark.withdrawn!==true)throw Error('该表单已进入提交流程，请核对官网结果');
  }
}
async function inspectReview(context, spec, dir = directory) {
  if (!spec || typeof spec.reviewId !== 'string' || !receiptId.test(spec.reviewId) || spec.confirmSubmit !== true) {
    throw Error('需要有效核对单编号及明确提交指令');
  }
  const stored = JSON.parse(await fs.readFile(path.join(dir,spec.reviewId+'.json'),'utf8'));
  const { review } = stored;
  try{
    const marker=JSON.parse(await fs.readFile(claimFile(dir,stored),'utf8'));
    if(marker.withdrawn)throw reviewError('核对单已撤回，请重新预填');
  }catch(e){if(e.code!=='ENOENT')throw e;}
  const expiresAt = Date.parse(review.expiresAt);
  if (review.reviewId !== spec.reviewId || !Number.isFinite(expiresAt)) throw Error('核对单失效');
  if (Date.now() >= expiresAt) throw reviewError('核对单已过期，请重新预填核对');
  if (review.account !== spec.account || review.budget !== spec.budget || (review.discount>0&&spec.cashDue!==review.cashDue) || !spec.acceptedTerms || review.terms !== spec.acceptedTerms) {
    throw Error('请核对企业、现金预算和券后应付，并明确同意本次表单列出的完整官网协议');
  }
  let page;
  for (const candidate of context.pages().filter(tab => tab.url().split(/[?#]/)[0] === formUrl)) {
    if (await targetId(candidate) === stored.target) { page = candidate; break; }
  }
  if (!page) throw reviewError('原核对标签页已关闭或已离开表单');
  if(review.accountId&&spec.accountId&&review.accountId!==spec.accountId)throw Error('本次选择的加热账号 ID 与核对单不一致');
  await verifyAccount(context, review.account, undefined, review.accountId||spec.accountId);
  const source = /^\d{10}_\d+$/.test(spec.sourceId || '') ? '原单 '+spec.sourceId+'，' : '';
  let current;
  try { current = await page.evaluate(inspectForm,{coverSelector,url:formUrl,expectedAccount:review.account}); }
  catch (error) {
    if (error.message.includes('官网协议') || error.message.includes('协议控件')) throw reviewError(source+'官网协议未能核实，请重新核对后确认','TERMS_CHANGED');
    throw error;
  }
  if (!current.quoteReady) throw reviewError(source+(current.pending||'官网仍在计算优惠和现金应付')+'，请稍后重新核对','QUOTE_CHANGED');
  const changes = [['预算',review.budget,current.budget],['优惠抵扣',review.discount??0,current.discount],['现金应付',review.cashDue??review.budget,current.cashDue]]
    .filter(([,before,after])=>before!==after).map(([key,before,after])=>key+' ¥'+before.toFixed(2)+' → ¥'+after.toFixed(2));
  if (changes.length) throw reviewError(source+'官网金额发生变化，'+changes.join('，')+'。请重新核对','QUOTE_CHANGED');
  if(current.terms!==review.terms||(stored.agreementFingerprint&&digest(JSON.stringify(current.agreements))!==stored.agreementFingerprint))
    throw reviewError(source+'官网协议文字或链接发生变化，请重新核对后确认','TERMS_CHANGED');
  if (current.documentTime !== stored.documentTime || digest(current.snapshot) !== stored.fingerprint ||
      (current.account && current.account !== review.account)) throw reviewError(source+'原表单发生变化，请重新核对');

  return {page,stored,review,current,expiresAt};
}

async function submitReview(context,spec,dir=directory) {
  let inspected;
  try{
    inspected=await inspectReview(context,spec,dir);
    await require('./payment-guard.cjs').install(inspected.page);
  }
  catch(error){
    error.beforeSubmitClaim=true;
    throw error;
  }
  const {page,stored,review,current,expiresAt}=inspected;
  // One exclusive claim per tab document also covers duplicate review IDs for that page.
  const claim = claimFile(dir,stored);
  const claimRecord={reviewId:review.reviewId,claimedAt:new Date().toISOString()};
  try { await fs.writeFile(claim,JSON.stringify(claimRecord),{flag:'wx',mode:0o600}); }
  catch (e) { if (e.code === 'EEXIST') throw Error('该表单已进入提交流程，请在订单管理核对'); throw e; }
  const check = {coverSelector,url:formUrl,expected:current.snapshot,expiresAt,expectedAccount:review.account};
  try {
    await page.evaluate(inspectForm,{...check,action:'accept'});
    await page.getByRole('button',{name:/^(提交|免验证提交)$/}).filter({visible:true}).and(page.locator(':not(.finder-ui-desktop-btn_disabled):not([disabled]):not([aria-disabled="true"])')).waitFor({timeout:3500});
  } catch (e) {
    // These steps prepare the same form. No create button has been clicked yet.
    await fs.unlink(claim);
    e.beforeSubmitClaim=true;
    throw e;
  }
  try {
    await page.evaluate(inspectForm,{...check,action:'submit'});
  } catch (e) {
    throw Error('提交流程已锁定，请在原标签页及订单管理核对，勿重复提交。'+e.message);
  }
  // The official create page navigates to the new order. Keep the guard connected through this navigation.
  await page.waitForURL(u=>!!receiptOrderId(u),{timeout:6500,waitUntil:'commit'}).catch(()=>{});
  const created=receiptOrderId(page.url());
  if(created)await storeReceivedId(dir,review.reviewId,created);
  return { status:'已点击提交，建单结果待核对', ...(created?{orderId:created}:{}),reviewId:review.reviewId, account:review.account,
    name:review.name, budget:review.budget, next:'请在原标签页查看平台回执，并在订单管理核对订单号、名称与金额。' };
}

module.exports = { saveReview, submitReview, inspectReview, withdrawReview,claimedOrderId };
