'use strict';

const { createHash } = require('node:crypto');
const HOME = 'https://channels.weixin.qq.com/promote/pages/platform/home';
const dialog = '.finder-ui-desktop-dialog:visible';
const groupClass = '.finder-ui-desktop-form__control-group';
const valueClass = '.finder-ui-desktop-form__dropdown__value:visible';
const compact = text => text.replace(/\s+/g, '');
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = text => new RegExp('^\\s*' + escape(text) + '\\s*$');
const requireValue = (valid, message) => { if (!valid) throw new Error(message); };
const fingerprint = src => createHash('sha256').update(src).digest('hex');
const field = (page, name) => page.locator('form ' + groupClass).filter({
  has: page.locator('.finder-ui-desktop-form__label', { hasText: new RegExp('^\\s*'+escape(name)) }),
}).filter({visible:true});

// 北京时间没有夏令时。只在标准短视频订单使用，长期计划有独立的日期和时段。
function checkStart({startAt,startDay},now=Date.now()){
  if(startAt==null&&startDay==null)return;
  requireValue(startAt==null||startDay==null,'startAt 和 startDay 只能指定一个');
  if(startAt!=null)requireValue(typeof startAt==='string'&&/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):00$/.test(startAt),'定时加热只接受北京时间整点 YYYY-MM-DD HH:00');
  const day=startAt!=null?startAt.slice(0,10):startDay;
  const date=t=>new Date(t+8*3600000).toISOString().slice(0,10);
  requireValue(day===date(now)||day===date(now+86400000),'标准订单只能选择北京时间今天或明天');
  if(startAt!=null)requireValue(Date.parse(startAt.replace(' ','T')+':00+08:00')>now,'定时加热必须晚于当前北京时间');
}

// 本企业现金标准订单实测。预检通过后仍以当前素材的下拉选项、输入限制和报价为准。
function checkBudget(goal,budget){
  const min=['商品ROI','商品净成交ROI'].includes(goal)?300:
    ['商品点击数','商品成交数','商品净成交数'].includes(goal)?100:
    ['直播预约','关注数'].includes(goal)?50:
    ['总点赞数','爱心赞数','播放数','智能加热'].includes(goal)?10:null;
  if(!min)return;
  const step=Math.min(min,100);
  requireValue(budget>=min&&budget<=300000&&budget%step===0,
    goal+'订单预算须为 '+min+' 至 300000 元，且为 '+step+' 元的倍数');
}

const bidField=goal=>goal==='关注数'?'单个关注转化出价':/ROI/i.test(goal)?'自定义ROI':/成交|商品点击/.test(goal)?'单个用户转化出价':null;

function validate(spec) {
  requireValue(spec && typeof spec === 'object' && !Array.isArray(spec), '请提供加热任务参数');
  const allowed = ['type','orderType','author','videos','budget','goal','name','hours','dates','times','charge','bid','startDay','startAt'];
  const type = spec.type ?? '短视频';
  requireValue(type==='短视频','当前仅验证短视频标准订单和长期计划的表单预填。其他类型待实际演示。');
  for (const key of Object.keys(spec)) requireValue(allowed.includes(key), '不支持的参数：' + key);
  requireValue(typeof spec.author === 'string' && spec.author.trim(), '请指明视频号昵称');
  requireValue(Number.isSafeInteger(spec.budget) && spec.budget > 0, '请提供正整数人民币预算（元）');
  for (const key of ['goal','name','charge']) if (spec[key] != null) requireValue(typeof spec[key] === 'string' && spec[key].trim(), '无效字段：'+key);
  if (spec.name != null) requireValue(spec.name.length <= 25, '订单名称最多 25 字');
  requireValue(Array.isArray(spec.videos) && spec.videos.length && spec.videos.every(s=>typeof s === 'string' && s.trim()) && new Set(spec.videos.map(compact)).size===spec.videos.length, '请提供互不重复的唯一视频描述');
  requireValue(['标准订单','长期计划'].includes(spec.orderType ?? '标准订单'), '当前支持标准订单和短视频长期计划');
  if(spec.bid!=null)requireValue(Number.isFinite(spec.bid)&&spec.bid>0,'目标出价须为正数');
  if (spec.orderType === '长期计划') {
    requireValue(type==='短视频' && spec.hours==null, '长期计划使用短视频、加热日期和每日时段');
    const {dates,times} = spec;
    requireValue(Array.isArray(dates)&&dates.length===2&&dates.every(v=>typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v)&&dates[1]>=dates[0], '请提供有效的长期计划起止日期 YYYY-MM-DD');
    requireValue(Array.isArray(times)&&times.length===2&&times.every(v=>typeof v==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))&&times[1]>times[0], '请提供同一天内的起止时段 HH:mm');
    requireValue(spec.startAt==null&&spec.startDay==null,'长期计划请使用起止日期及每日时段');
  } else {
    requireValue(spec.dates==null&&spec.times==null,'dates 和 times 仅用于短视频长期计划');
    checkStart(spec);
    checkBudget(spec.goal,spec.budget);
    requireValue(spec.videos.length<=50,'每笔标准订单最多选择 50 条视频');
    if(spec.hours!=null)requireValue([6,8,12,24].includes(spec.hours),'短视频标准订单时长请选择 6、8、12 或 24 小时');
    if(spec.bid!=null){
      requireValue(bidField(spec.goal),'请指定支持控成本出价的商品目标');
      const roi=/ROI/i.test(spec.goal),precision=roi?4:3;
      const [low,high]=roi?[0.5,50]:[0.1,spec.goal==='关注数'?50:/点击/.test(spec.goal)?30:5000];
      requireValue(Number(spec.bid.toFixed(precision))===spec.bid,'该目标出价最多支持 '+precision+' 位小数');
      requireValue(Number.isFinite(spec.bid)&&spec.bid>=low&&spec.bid<=high,spec.goal+'出价须为 '+low+' 至 '+high);
    }
  }
}

async function dropdown(scope, requested) {
  const current = scope.locator(valueClass);
  await current.waitFor();
  if (!requested || (await current.innerText()).trim() === requested) return (await current.innerText()).trim();
  await scope.locator('dt:visible').click();
  const options = scope.locator('.finder-ui-desktop-dropdown__list-ele-contain:visible');
  const match = options.filter({hasText: exact(requested)});
  requireValue(await match.count()===1, '官网未提供「'+requested+'」，可选：'+(await options.allInnerTexts()).join('、'));
  await match.click();
  await current.filter({hasText:exact(requested)}).waitFor();
  return (await current.innerText()).trim();
}

async function pickAuthor(page, box, author) {
  const names = '.entry-card .title > div:first-child > div:first-child > span:first-child';
  const active = box.locator(names + ':visible').first();
  await active.waitFor();
  if ((await active.innerText()).trim()===author) return;
  await box.getByText('添加其他作者',{exact:true}).click();
  const search = box.getByPlaceholder('输入视频号，回车或点击按钮搜索');
  await search.fill(author);
  await search.press('Enter');
  const candidates = box.locator('.entry-card').filter({has:page.locator('.title > div:first-child > div:first-child > span:first-child',{hasText:exact(author)})});
  const select = candidates.getByRole('button',{name:'选择',includeHidden:true});
  try { await select.first().waitFor({state:'attached',timeout:15000}); }
  catch { throw new Error('官网搜索未返回可选的精确昵称：'+author); }
  requireValue(await select.count()===1, '同名视频号存在多个结果：'+author);
  await candidates.hover();
  await select.click();
  await box.getByText('添加其他作者',{exact:true}).waitFor();
  requireValue((await box.locator(names+':visible').first().innerText()).trim()===author,'当前视频作者与指定昵称不符');
}

const coverSelector='.feed-card.large img[alt="视频封面"], .finder-card .grid.grid-cols-5 > div > div > img.object-cover';
const pickerSelector=':is(.select-videos-dialog,.select-author-dialog) .finder-ui-desktop-dialog:visible';
const transfer=(r,key)=>r.url().startsWith('https://channels.weixin.qq.com/promote/api/web/transfer/')&&new URL(r.url()).pathname.endsWith('/'+key);

async function selectTableVideos(page,box,spec){
  await box.getByText('添加其他作者',{exact:true}).click();
  const input=page.getByPlaceholder('输入作者的视频号昵称');
  await input.fill(spec.author);
  const [response]=await Promise.all([
    page.waitForResponse(r=>transfer(r,'searchAccount')&&r.request().postDataJSON().query===spec.author),
    input.press('Enter')
  ]);
  const authors=(await response.json()).data?.list?.filter(a=>a.nickName===spec.author);
  requireValue(authors?.length===1&&authors[0].username,'官网未找到唯一匹配的作者：'+spec.author);
  const choice=page.locator('.finder-ui-desktop-popover__desc:visible .group span.truncate').filter({hasText:exact(spec.author)});
  await choice.click();
  await input.waitFor({state:'hidden'});
  await box.locator('span.truncate:visible').filter({hasText:exact(spec.author)}).first().waitFor();
  const search=box.getByPlaceholder('搜索视频描述'),videos=[];
  for(const title of spec.videos){
    const keyword=Array.from(title.trim().split(/[#@]/)[0].trim()||title.trim()).slice(0,24).join('').trim();
    await search.fill(keyword);
    const [reply]=await Promise.all([
      page.waitForResponse(r=>transfer(r,'selectVideoMaterial')&&r.request().postDataJSON().req?.keyword===keyword),
      search.press('Enter')
    ]);
    const json=await reply.json(),result=json.data?.resp;
    requireValue(reply.ok()&&!json.errCode&&!json.data?.baseResp?.errcode&&result?.videos&&
      reply.request().postDataJSON().req.finderUsername===authors[0].username,'素材查询失败或当前作者不一致');
    const matches=result.videos.filter(v=>compact(v.description||'').includes(compact(title)));
    const video=matches[0];
    requireValue(matches.length===1&&(!result.hasMore||compact(video.description)===compact(title)),
      '未找到唯一视频，请提供完整描述：'+title);
    requireValue(video.coverUrl&&video.exportId&&!videos.some(v=>v.exportId===video.exportId||v.videoId===(video.globalExportId||video.exportId)),'视频重复或缺少标识：'+title);
    // 搜索高亮会分词、改大小写并追加同义词。标题按响应核对，行按封面定位，完成后再核对报价 ID。
    const row=box.locator('tr:visible').filter({has:page.locator('img[src='+JSON.stringify(video.coverUrl)+']')});
    const label=row.locator('label:has(input[type=checkbox])');
    await label.waitFor().catch(()=>{throw Error('未找到唯一匹配的素材封面：'+title);});
    const checkbox=label.locator('input');
    requireValue(!await checkbox.isChecked()&&await checkbox.isEnabled(),'素材已选或不可投放：'+title);
    await label.click();
    await label.locator('input:checked').waitFor({state:'attached'});
    videos.push({title:video.description,videoId:video.globalExportId||video.exportId,exportId:video.exportId,coverHash:fingerprint(video.coverUrl)});
  }
  const [quote]=await Promise.all([
    page.waitForResponse(r=>transfer(r,'inquiryPromotionPrice')&&r.request().postDataJSON().exportIds?.length>0,{timeout:15000}),
    box.getByRole('button',{name:'完成',exact:true}).click()
  ]);
  await box.waitFor({state:'hidden'});
  const quoted=quote.request().postDataJSON().exportIds,price=await quote.json();
  requireValue(quote.ok()&&!price.errCode&&price.data?.priceInfo&&JSON.stringify([...quoted].sort())===JSON.stringify(videos.map(v=>v.exportId).sort()),'官网报价的素材编号与选片不一致');
  return videos;
}

async function selectVideos(page, spec) {
  const box = page.locator(pickerSelector);
  await box.waitFor();
  if(await box.evaluate(e=>!!e.closest('.select-videos-dialog')))return selectTableVideos(page,box,spec);
  await pickAuthor(page, box, spec.author);
  const search = box.getByPlaceholder('搜索视频描述');
  const result = [];
  for (const requested of spec.videos) {
    const query=requested.trim().replace(/\s+/g,' ');
    // 官网搜索整条含话题、换行的描述时可能返回空；用正文检索，仍按完整请求匹配返回卡片。
    const searchText=(query.split(/[#@]/)[0].trim()||query).slice(0,24);
    await search.fill(searchText);
    // Wait for the site's own result before reading its matching cards.
    const [response] = await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/getFinderObject') && r.request().resourceType()==='xhr'),
      search.press('Enter'),
    ]);
    requireValue(response.ok(), '官网素材搜索失败：'+response.status());
    await response.finished();
    const matches = box.locator('.video-card').filter({has:page.locator('.content',{hasText:query})});
    try { await matches.first().waitFor({timeout:8000}); }
    catch { throw new Error('搜索结果没有完整显示指定描述，请换用唯一标题片段：'+query); }
    const scroller=box.locator('.overflow-y-auto').filter({has:page.locator('.video-card')}).last();
    if (await scroller.count()) requireValue(await scroller.evaluate(e=>e.scrollHeight<=e.clientHeight+2) || (await matches.locator('.content').first().innerText()).trim()===query, '搜索结果需翻页，请提供完整或更具体的视频描述：'+query);
    requireValue(await matches.count()===1, '多条视频符合描述，请提供更具体的标题：'+query);
    const card=matches.first();
    requireValue(!(await card.getAttribute('class')).split(/\s+/).includes('selected'), '多个描述指向同一视频：'+query);
    const title=(await card.locator('.content').innerText()).trim();
    const published=(await card.locator('.content').locator('..').locator(':scope > span').innerText()).trim();
    const cover=await card.locator('img[alt="视频封面"]').getAttribute('src');
    requireValue(cover, '官网未显示所选视频封面');
    await card.click();
    await box.locator('.video-card.selected').filter({has:page.locator('.content',{hasText:query})}).waitFor();
    const data=(await response.json()).data;
    const candidates=(data?.objects||[]).filter(o=>o.description===title&&o.accountInfo?.nickName===spec.author);
    const videoId=candidates.length===1?(candidates[0].globalExportId||candidates[0].exportId):null;
    result.push({title,published,coverHash:fingerprint(cover),...(videoId?{videoId}: {})});
  }
  const count=box.getByText(result.length+'个视频',{exact:true}).filter({visible:true});
  await count.first().waitFor();
  await box.getByRole('button',{name:'完成',exact:true}).click();
  await box.waitFor({state:'hidden'});
  return result;
}

async function budgetField(page, budget, daily) {
  const control = field(page,daily?'每日预算':'订单预算');
  const choices=control.locator('label:has(input[type=radio])');
  const preset=choices.filter({hasText:new RegExp('^[￥¥]\\s*'+budget+'$')});
  if (await preset.count()) { await preset.click(); return; }
  await choices.filter({hasText:'自定义'}).click();
  const input=control.locator('input[type=text]:visible');
  await input.waitFor();
  const range=(await input.getAttribute('placeholder')||'').match(/(\d+)\s*-\s*(\d+)/);
  if (range) requireValue(budget>=Number(range[1])&&budget<=Number(range[2]),'官网允许预算范围为 '+range[1]+' 至 '+range[2]+' 元');
  await input.fill(String(budget));
  await input.press('Tab');
  const confirm=control.getByRole('button',{name:'完成',exact:true});
  requireValue(!/btn_disabled/.test(await confirm.getAttribute('class')),'官网未接受此预算：'+(await control.innerText()).replace(/\s+/g,' '));
  await confirm.click();
  await input.waitFor({state:'hidden'});
}

async function calendarDay(page, value) {
  const [year,month,day]=value.split('-').map(Number);
  const panels=page.locator('.finder-ui-desktop-picker__panel_day:visible');
  for(let step=0;step<25;step++){
    await panels.first().waitFor();
    const headings=await panels.locator('.finder-ui-desktop-picker__panel__hd').allInnerTexts();
    const ix=headings.findIndex(h=>compact(h)===year+'年'+month+'月');
    if(ix>=0) {
      const item=panels.nth(ix).locator('td a:not(.finder-ui-desktop-picker__faded):not(.finder-ui-desktop-picker__disabled)').filter({hasText:exact(String(day))});
      requireValue(await item.count()===1,'官网日历不允许选择 '+value);
      await item.click();
      return;
    }
    const next=panels.last().locator('button.finder-ui-desktop-btn__icon__right:visible');
    requireValue(await next.count()===1, '日期超出官网当前可选范围：'+value);
    await next.click();
  }
  throw new Error('日期超出可浏览范围：'+value);
}

async function period(page, spec) {
  const date=field(page,'加热日期');
  const inputs=date.locator('input:visible');
  await inputs.first().click();
  for(const value of spec.dates) await calendarDay(page,value);
  requireValue((await inputs.first().inputValue())===spec.dates[0] && (await inputs.last().inputValue())===spec.dates[1], '官网起止日期与任务不符');
  const period=field(page,'加热时段');
  const times=period.locator('input:visible');
  for(const i of [1,0,1]) {
    const time=times.nth(i);
    if((await time.inputValue())===spec.times[i])continue;
    await time.click();
    const [hour,minute]=spec.times[i].split(':');
    for (const [unit,value] of [['hour',hour],['minute',minute]]) {
      const item=period.locator('.finder-ui-desktop-picker__time__'+unit+':visible li').filter({hasText:exact(value)});
      requireValue(await item.count()===1,'官网未提供加热时段 '+spec.times[i]);
      await item.click();
    }
    await period.locator('.finder-ui-desktop-form__label').click();
  }
  requireValue((await times.first().inputValue())===spec.times[0] && (await times.last().inputValue())===spec.times[1], '官网每日加热时段与任务不符');
}

async function readFields(page) {
  return await page.locator('form '+groupClass+':visible').evaluateAll(groups=>Object.fromEntries(groups.map(g=>{
    const label=g.querySelector(':scope > label')?.innerText.trim();
    const input=[...g.querySelectorAll('input')].filter(e=>e.getClientRects().length&&e.type!=='radio'&&e.type!=='checkbox').map(e=>e.value||e.placeholder);
    const dropdown=g.querySelector('.finder-ui-desktop-form__dropdown__value');
    const radio=g.querySelector('input[type=radio]:checked');
    return [label, dropdown?.innerText.trim()||radio?.closest('label')?.innerText.replace(/\s+/g,'')||input.join(' — ')||g.querySelector('.finder-ui-desktop-form__controls')?.innerText.trim()||''];
  })));
}

async function receipt(page,budget,daily) {
  const label=daily?'每日预算':'订单预算';
  const payLabel=daily?'每日需支付':'需支付';
  const summary=page.locator('.w-full.text-right:visible').filter({has:page.getByText(label,{exact:true})});
  await summary.getByText(payLabel,{exact:true}).waitFor({timeout:25000});
  const row=summary.getByText(label,{exact:true}).locator('../..');
  const match=new RegExp('^'+label+'[￥¥]'+budget+'(?:\\.0+)?$');
  const check = await row.evaluateHandle(e=>e);
  try {
    await page.waitForFunction(({el,source})=>new RegExp(source).test(el.innerText.replace(/[\s,]/g,'')),{el:check,source:match.source},{timeout:7000});
  } catch { throw new Error('官网金额与任务不符：'+compact(await row.innerText())); }
  finally {await check.dispose();}
  return (await summary.innerText()).trim();
}

async function runPlan(page,spec){
  validate(spec);
  const type='短视频';
  requireValue(page.url()==='about:blank' || page.url().split('?')[0]===HOME,'请使用新标签页或官方首页，避免覆盖已有订单表单');
  if(page.url()==='about:blank')await page.goto(HOME,{waitUntil:'domcontentloaded'});
  const homeCard=page.locator('.finder-card').filter({has:page.getByText('快速加热',{exact:true})});
  await homeCard.getByRole('button',{name:'创建订单'}).click();
  const chooser=page.locator('label:has(input[type=radio])').filter({hasText:exact(type)});
  await page.locator('form').waitFor({state:'attached'});
  if(!await chooser.locator('input').isChecked()){
    const open=page.locator(dialog);
    if(await open.count()){
      const cancel=open.getByRole('button',{name:'取消',exact:true});
      if(await cancel.count())await cancel.click();
      else await open.locator('.finder-ui-desktop-dialog__close-btn').click();
    }
    await chooser.click();
  }
  const picker=page.locator(pickerSelector);
  await picker.waitFor({timeout:1600}).catch(()=>{});
  if(!await picker.isVisible())await page.getByText(/^(添加视频|添加)$/).filter({visible:true}).click();
  const videos=await selectVideos(page,spec);
  return finishPlan(page,spec,videos);
}

async function verifyBidRange(input,goal,bid) {
  // Copied orders can already show the desired bid while the portal is still loading its limits.
  const until=Date.now()+12000;
  do {
    const hint=await input.getAttribute('placeholder')||'';
    const limits=hint.match(/(?:^|[^\d.,])(\d+(?:\.\d+)?)\s*[-~～至–—]\s*(\d+(?:\.\d+)?)(?![\d.,])/);
    if(limits){
      const min=Number(limits[1]),max=Number(limits[2]);
      if(min<=max&&max>0) {
        requireValue(bid>=min&&bid<=max,goal+'出价 '+bid+' 超出官网范围 '+min+' 至 '+max);
        return;
      }
    }
    await input.page().waitForTimeout(150);
  } while(Date.now()<until);
  throw Error('官网尚未返回'+goal+'的有效出价范围，暂未核实出价 '+bid+'，请重试核价');
}
async function setStandardFields(page,spec,goal) {
  let bid=null, startAt=null;
  if(spec.bid!=null){
    const inputGroup=bidField(goal);
    requireValue(inputGroup,'该目标的出价单位尚未核实，请检查官网');
    const input=field(page,inputGroup).locator('input[type=text]:visible');
    await dropdown(field(page,'出价方式'),'控成本加热');
    await input.waitFor();
    await verifyBidRange(input,goal,spec.bid);
    if(Number(await input.inputValue())!==spec.bid){await input.fill(String(spec.bid));await input.blur();}
    requireValue(Number(await input.inputValue())===spec.bid,'官网回读出价不一致');
    bid=spec.bid;
  }
  checkStart(spec);
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const scheduled=spec.startAt??(spec.startDay&&spec.startDay!==today?spec.startDay+' 00:00':null);
  const control=field(page,'定时加热');
  if(scheduled){
    checkStart({startAt:scheduled});
    await control.locator('label').filter({hasText:exact('自定义')}).click();
    const date=page.getByPlaceholder('选择日期',{exact:true}).filter({visible:true});
    await date.click();await date.fill(scheduled);await date.press('Enter');
    await control.locator('.finder-ui-desktop-form__label').click();
    requireValue(await date.inputValue()===scheduled,'官网未保留指定整点');
    startAt=scheduled;
  }else if(await control.count()){
    const immediate=control.locator('label').filter({hasText:exact('不定时')});
    await immediate.click();
    requireValue(await immediate.locator('input').isChecked(),'当日订单定时状态未核实');
    startAt='当日审核通过后';
  }else requireValue(!spec.startDay,'未找到定时加热选项');
  return {bid,startAt};
}
async function finishPlan(page,spec,videos) {
  const type='短视频',orderType=spec.orderType??'标准订单';
  const sources=await page.locator(coverSelector).filter({visible:true}).evaluateAll(images=>images.map(img=>img.getAttribute('src')));
  const actual=sources.map(fingerprint).sort(), expected=videos.map(v=>v.coverHash).sort();
  requireValue(JSON.stringify(actual)===JSON.stringify(expected),'官网已选视频封面与素材选择结果不一致');
  const order=page.locator('label:has(input[type=radio])').filter({hasText:exact(orderType)});
  if(!await order.locator('input').isChecked())await order.click();
  const daily=orderType==='长期计划';
  const goal=await dropdown(field(page,'优先提升目标'),spec.goal);
  if(!daily)checkBudget(goal,spec.budget);
  const charge=field(page,'扣费方式');
  if(spec.charge) await charge.locator('label:has(input[type=radio])').filter({hasText:exact(spec.charge)}).click();
  if(daily)await period(page,spec);
  else await dropdown(field(page,'加热时长'),spec.hours!=null?spec.hours+'小时':undefined);
  const payment=field(page,'扣费资金类型');
  const cash=payment.locator('label:has(input[type=radio])').filter({hasText:exact('现金')});
  if(!await cash.locator('input').isChecked())await cash.click();
  await budgetField(page,spec.budget,daily);
  const standard=(!daily)?await setStandardFields(page,spec,goal):{};
  const nameInput=field(page,'订单名称').locator('input:visible');
  if(spec.name){await nameInput.fill(spec.name);await nameInput.blur();}
  const paymentSummary=await receipt(page,spec.budget,daily);
  if(standard.bid!=null)await verifyBidRange(field(page,bidField(goal)).locator('input[type=text]:visible'),goal,standard.bid);
  const fields=await readFields(page);
  requireValue(fields['扣费资金类型']==='现金' && fields['优先提升目标']===goal, '官网资金类型或目标与任务不符');
  if(!daily&&fields['出价方式']==='控成本加热'&&standard.bid==null){
    const label=bidField(goal),bid=Number(fields[label]);
    requireValue(label&&Number.isFinite(bid)&&bid>0,'请提供'+goal+'的控成本出价');
    await verifyBidRange(field(page,label).locator('input[type=text]:visible'),goal,bid);
    standard.bid=bid;
  }
  if(standard.bid!=null)requireValue(fields['出价方式']==='控成本加热'&&Number(fields[bidField(goal)])===standard.bid,'官网报价中的出价方式或出价与任务不符');
  if (spec.charge) requireValue(fields['扣费方式']===spec.charge,'官网扣费方式与任务不符');
  if (spec.name) requireValue(fields['订单名称']===spec.name,'官网订单名称与任务不符');
  if (!daily && spec.hours!=null) requireValue(fields['加热时长']===spec.hours+'小时','官网加热时长与任务不符');
  const errors=(await page.locator('form :is(.finder-ui-desktop-form__error,.finder-ui-desktop-form__msg_warn):visible').allInnerTexts()).filter(Boolean);
  requireValue(!errors.length,errors.join('；'));
  if(standard.startAt==='当日审核通过后')requireValue(fields['定时加热']==='不定时','官网未保留不定时选项');
  else if(standard.startAt){
    checkStart(standard);
    requireValue(fields['定时加热']==='自定义'&&await page.getByPlaceholder('选择日期',{exact:true}).filter({visible:true}).inputValue()===standard.startAt,'报价后的投放时间与要求不符');
  }
  const billed=paymentSummary.split('\n').map(s=>s.trim()).filter(Boolean);
  return {status:'ready',submitted:false,...standard,url:page.url().split('?')[0],type,orderType,author:spec.author,videos,budget:spec.budget,currency:'CNY',basis:daily?'每天':'整单',name:fields['订单名称'],goal,hours:daily?null:parseFloat(fields['加热时长']),paymentSummary,fields,...(daily?{dates:spec.dates,times:spec.times}:{}),displayedPayment:billed.slice(billed.lastIndexOf(daily?'每日需支付':'需支付')+1).join('')};
}

module.exports = {checkStart,coverSelector,pickerSelector,runPlan,validate,finishPlan,selectVideos,bidField};
