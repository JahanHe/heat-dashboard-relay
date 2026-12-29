'use strict';

const readWindow=require('./read-window.cjs');
const base = 'https://channels.weixin.qq.com/promote/pages/platform/';
const reports = {
  orders: ['order-list?tab=standard', 'getPromotionOrderList', 'getPromotionOrderIndicator'],
  plans: ['order-list?tab=plan', 'getPromotionPlanList', 'getPromotionPlanIndicator'],
  'holistic-orders': ['order-list?tab=holistic', 'searchRoi2PromotionOrderList'],
  analysis: ['data-analysis', 'queryIndicator'],
  'holistic-analysis': ['live/live-promote-holistic-statistic', 'searchRoi2PromotionOrderList', 'searchLivePromotionOrderList'],
};
const boards = ['账户标准看板', '短视频标准看板', '直播间标准看板', '短视频看板'];
const analysisFields = {objects:'加热对象', orderTypes:'订单类型', materialTypes:'直播间加热素材类型'};
const tableSelector = '.finder-ui-desktop-table__core-table:visible';
const dateInput = (page, start) => page.locator('input[placeholder="' + (start ? '开始日期' : '结束日期') + '"]:visible').first();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function validate(spec,analysisFloor='2026-01-01') {
  const allowed = ['report', 'start', 'end', 'maxPages', 'board', 'name', 'id', 'status', 'analysisFilters'];
  for (const k of Object.keys(spec)) if (!allowed.includes(k)) throw Error('未知报表参数：' + k);
  if (!Object.hasOwn(reports, spec.report)) throw Error('未知报表类型');
  for (const k of ['name','id','status']) {
    if (spec[k] === undefined) continue;
    if (!['orders','plans'].includes(spec.report) || typeof spec[k] !== 'string' || !spec[k].trim())
      throw Error('仅标准订单及长期计划支持非空筛选参数：' + k);
  }
  if (spec.analysisFilters !== undefined) {
    const filters = spec.analysisFilters;
    if (spec.report !== 'analysis' || !filters || typeof filters !== 'object' || Array.isArray(filters))
      throw Error('analysisFilters 仅支持标准数据分析，须为对象');
    for (const [key, values] of Object.entries(filters)) {
      if (!(Object.hasOwn(analysisFields,key) || key === 'goals')) throw Error('未知分析筛选：' + key);
      if (!Array.isArray(values) || values.some(v => key === 'goals'
        ? !Array.isArray(v) || v.length !== 2 || v.some(s => typeof s !== 'string' || !s.trim())
        : typeof v !== 'string' || !v.trim()) || new Set(values.map(v => JSON.stringify(v))).size !== values.length)
        throw Error('分析筛选须为不重复的选项数组，目标须同时注明分类与名称');
      if (values.length && key === 'materialTypes' && spec.board !== '直播间标准看板') throw Error('素材类型仅支持直播间标准看板');
      if (values.length && key === 'goals' && spec.board === '直播间标准看板') throw Error('该直播间标准看板没有优先提升目标控件');
    }
  }
  if (spec.id && spec.name) throw Error('请选择名称或 ID 作为查询方式');
  for (const key of ['start', 'end']) {
    if (spec[key] === undefined) continue;
    const iso = spec[key];
    if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(Date.parse(iso)) ||
        new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('日期必须是有效的 YYYY-MM-DD');
  }
  if (Boolean(spec.start) !== Boolean(spec.end) || spec.start > spec.end) throw Error('请提供顺序正确的开始和结束日期');
  if (spec.maxPages !== undefined && (!Number.isSafeInteger(spec.maxPages) || spec.maxPages < 1)) throw Error('maxPages 必须是正整数');
  if (spec.board !== undefined && (spec.report !== 'analysis' || !boards.includes(spec.board))) throw Error('请选择官方标准数据看板');
  if (spec.report === 'analysis' && spec.start < analysisFloor) throw Error('标准数据分析支持 '+analysisFloor+' 起的数据');
}

async function selectDates(page, start, end) {
  await dateInput(page, true).click();
  const panels = page.locator('.finder-ui-desktop-picker__panel_day:visible');
  for (const date of [start, end]) {
    const [y, m, d] = date.split('-').map(Number);
    const month = y * 12 + m;
    const deadline = Date.now() + 95000;
    for (;;) {
      if (Date.now() > deadline) throw Error('在可用时间内无法定位该月份');
      const labels = await panels.locator('.finder-ui-desktop-picker__panel__label').allTextContents();
      if (labels.length !== 4) throw Error('日历月份无法读取');
      const shown = [0, 2].map(i => parseInt(labels[i], 10) * 12 + parseInt(labels[i + 1], 10));
      if (shown.includes(month)) {
        const day = panels.nth(shown.indexOf(month)).locator('td:not([class*=disabled]) a:not([class*=faded]):not([class*=disabled])').filter({hasText: new RegExp('^' + d + '$')});
        if (await day.count() !== 1) throw Error('日期超出该页面可选范围：' + date);
        await day.click();
        break;
      }
      const previous = month < shown[0];
      const nav = panels.locator('.finder-ui-desktop-btn__icon__' + (previous ? 'left' : 'right'));
      if (!await nav.isEnabled()) throw Error('日期超出该页面可选范围：' + date);
      await nav.click();
      const next = await panels.locator('.finder-ui-desktop-picker__panel__label').allTextContents();
      if (String(labels) === String(next)) throw Error('日历无法到达指定月份');
    }
  }
  if (await dateInput(page, true).inputValue() !== start || await dateInput(page, false).inputValue() !== end)
    throw Error('平台未接受指定日期');
}

async function orderFilters(page, report, {name,id,status}) {
  const label = report === 'orders' ? '订单' : '计划';
  if (name || id) {
    const more = page.getByText('展开',{exact:true}).filter({visible:true});
    if (await more.count()) await more.click();
    const mode=id?'ID':'名称',input=page.locator('input[placeholder^="请输入'+label+mode+'"]:visible');
    if (!await input.count()) {
      await page.getByText(label+(id?'名称':'ID'),{exact:true}).filter({visible:true}).click();
      await page.locator('.finder-ui-desktop-dropdown__list-ele-contain:visible').getByText(label+mode,{exact:true}).click();
    }
    await input.fill(id ?? name);
  }
  if (status) {
    await page.getByText('选择订单状态',{exact:true}).filter({visible:true}).click();
    const choice = page.locator('.finder-ui-desktop-dropdown__list-ele-contain:visible').getByText(status,{exact:true}).filter({visible:true});
    const deadline = Date.now() + 6000;
    for (;;) {
      readWindow.check();
      const matches = await choice.count();
      if (matches === 1) break;
      if (Date.now() >= deadline) {
        if (matches > 1) throw Error('官网状态「'+status+'」有 '+matches+' 个可见选项，无法唯一选择');
        throw Error('平台未提供该状态：'+status+'（等待后仍无可见选项）');
      }
      await pause(100);
    }
    await choice.click();
  }
  await page.getByRole('button',{name:'筛选',exact:true}).click();
}

// Only observe requests made by the page in response to normal navigation and read-only controls.
async function loaded(page, report, action, {turnPage = false, orderIds} = {}) {
  readWindow.check();
  const [, main, secondary] = reports[report];
  const results = new Map();
  const pending = new WeakSet();
  const started = request => pending.add(request);
  let detailFilter, summaryFilter, summaryCapturedAt;
  let failure, last = Date.now();
  const listener = async response => {
    if (!pending.has(response.request())) return;
    const url = new URL(response.url());
    const name = url.pathname.split('/').pop();
    if (url.origin !== 'https://channels.weixin.qq.com' || ![main, secondary].includes(name)) return;
    try {
      const request = response.request().postDataJSON();
      const query = request?.req ?? request ?? {};
      if(orderIds&&name===main){
        const requested=[...new Set(String(query.promotionId??'').split(',').map(s=>s.trim()))].sort();
        if(JSON.stringify(requested)!==JSON.stringify([...orderIds].sort()))return;
      }
      const body = await response.json();
      const remote = body.data;
      if (!response.ok() || !remote || (remote.baseResp?.errcode || body.errcode || body.errCode)) throw Error('平台数据请求失败：' + name);
      const payload = remote.resp ?? remote;
      let tag = name;
      if (report === 'analysis') tag = String(query.cardType);
      // The holistic order overview and its order table issue separate calls.
      if (report === 'holistic-orders' && !Object.hasOwn(query, 'promotionTarget')) return;
      if (report === 'analysis' && (tag === '3' || tag === '1')) {
        const scope={dimFilters:query.dimFilters, deliveryStartTime:query.deliveryStartTime, deliveryEndTime:query.deliveryEndTime};
        if (tag==='3') detailFilter={...scope,dimensions:query.dimensions};
        else { summaryFilter=scope; summaryCapturedAt=new Date().toISOString(); }
      }
      results.set(tag, payload);
      last = Date.now();
    } catch (error) { failure = error; }
  };
  page.on('request', started);
  page.on('response', listener);
  try {
    await action();
    const deadline = Date.now() + 95000;
    while (Date.now() < deadline) {
      readWindow.check();
      if (failure) throw failure;
      const data = results.get(report === 'analysis' ? '3' : main);
      if (data) {
        const total = data.selectContext?.totalCount ?? data.total;
        let ready = true;
        if (report === 'orders' || report === 'plans') ready = !total || results.has(secondary);
        if (report === 'analysis') ready = turnPage || ['1','2','4'].every(k => results.has(k));
        if (report === 'holistic-analysis') ready = results.has(secondary);
        if (ready && Date.now() - last >= (turnPage&&report==='orders'?60:300)) return { total: report === 'holistic-analysis' ? null : total, results, detailFilter, summaryFilter, summaryCapturedAt };
      }
      await pause(90);
    }
    throw Error('未收到完整报表数据，请检查登录状态、权限或平台提示。');
  } finally {
    page.off('request', started);
    page.off('response', listener);
  }
}

// Select only the transient report controls; the similarly named save-default control updates the account.
async function selectAnalysisFilters(page, filters) {
  const clickButton = name => page.getByRole('button', {name, exact:true}).click();
  const reset = await loaded(page, 'analysis', () => clickButton('重置'));
  const options = Object.entries(filters).filter(([, values]) => values.length);
  if (!options.length) return reset;
  for (const [key, values] of options) {
    const field = key === 'goals' ? page.locator('.filter-field--promotion-type:visible')
      : page.locator('[data-label="' + analysisFields[key] + '"]:visible');
    if (await field.count() !== 1) throw Error('当前看板没有筛选控件：' + key);
    const toggle = field.locator('dt');
    await toggle.click();
    for (const value of values) {
      if (key === 'goals') {
        const group = field.locator('ul:visible').first().getByText(value[0], {exact:true});
        if (await group.count() !== 1) throw Error('未找到目标分类：' + value[0]);
        await group.click();
      }
      const text = key === 'goals' ? value[1] : value;
      const list = key === 'goals' ? field.locator('ul:visible').nth(1) : field.locator('ul:visible');
      const choice = list.getByText(text, {exact:true});
      if (await choice.count() !== 1) throw Error('当前看板未提供选项：' + text);
      await choice.click();
      if (!await choice.evaluate(e => e.closest('li')?.querySelector('input[type=checkbox]')?.checked === true))
        throw Error('页面未勾选分析选项：' + text);
    }
    await toggle.click();
  }
  return loaded(page, 'analysis', () => clickButton('筛选'));
}

async function tableData(page, preserveCells=false) {
  const table = page.locator(tableSelector).first();
  await table.waitFor();
  return table.evaluate((t, preserveCells) => {
    const headers = [...t.tHead.rows[0].cells].map(c => c.innerText.trim());
    const dataRows = [...t.tBodies].flatMap(body => [...body.rows]).filter(r => r.cells.length === headers.length);
    const rows = dataRows.map(r =>
      Object.fromEntries([...r.cells].flatMap((c,i) => headers[i] && headers[i] !== '操作' ? [[headers[i], c.innerText.trim().replace(/\s*\n\s*/g, ' ')]] : [])));
    const identityColumn=headers.findIndex(h=>h==='订单信息'||h==='计划信息');
    const identities = dataRows.map(r => r.cells[Math.max(identityColumn,0)].innerText.trim().split(/\n+/).map(s=>s.trim()));
    const indices=headers.map((name,i)=>name && name !== '操作' ? i : -1).filter(i=>i>=0);
    const cells=preserveCells ? dataRows.map(r=>indices.map(i=>r.cells[i].innerText.trim())) : undefined;
    return {columns: indices.map(i=>headers[i]), rows, identities, cells};
  }, preserveCells);
}
async function alignedOrderTable(data,orders,reread,timeout=5000){
  if(!Array.isArray(orders)||orders.some(o=>typeof o?.promotionId!=='string'))throw Error('官网订单响应缺少可核验的订单编号');
  const ids=orders.map(o=>o.promotionId).sort();
  if(new Set(ids).size!==ids.length)throw Error('官网订单响应返回重复编号');
  const deadline=Date.now()+timeout;
  while(JSON.stringify(data.identities.map(c=>c.at(-1)).sort())!==JSON.stringify(ids)){
    if(Date.now()>=deadline)throw Object.assign(Error('官网订单响应已返回，表格仍未切换到本次订单清单'),{code:'ORDER_TABLE_PENDING'});
    await pause(120);data=await reread();
  }
  return data;
}

async function alignedAnalysisTable(data, dimensions, reread, timeout=5000) {
  const expectedOrders=dimensions.map(dim=>dim.find(cell=>cell.id===20003)?.textValue);
  const pendingReason=()=>{
    if (data.rows.length!==dimensions.length) return '明细数据与页面行数不符（官网 '+dimensions.length+'，页面 '+data.rows.length+'）';
    if (data.rows.some((row,i)=>expectedOrders[i] && row['订单/计划'] && !row['订单/计划'].split(/\s+/).includes(expectedOrders[i])))
      return '官网明细名称与行维度 ID 不一致';
    return '';
  };
  const deadline=Date.now()+timeout;
  for (;;) {
    const reason=pendingReason();
    const columns=['订单/计划','作者','视频','直播间场次'].filter(name=>data.columns.includes(name));
    const missingLabel=data.rows.some(row=>columns.some(name=>!row[name]));
    if (!reason && !missingLabel) return data;
    if (Date.now()>=deadline) {
      if (reason) throw Error(reason);
      return data; // 官网偶尔没有名称，报表仍保留返回的维度编号。
    }
    await pause(150);
    data=await reread();
  }
}

function missingBoardMessage(requested, visible, catalog) {
  const shown='页面显示 '+(visible.join('、')||'未识别到看板入口');
  if(!catalog)return '未找到官网「'+requested+'」；'+shown+'，管理清单未能核实';
  const names=catalog.names.join('、')||'无';
  const listed=catalog.names.includes(requested);
  const conclusion=listed?'管理清单列有该名称，当前页面没有可用入口':catalog.names.length===catalog.total?'完整清单中没有该名称':'当前管理列表页未见该名称，清单尚未读全';
  return '官网「'+requested+'」不可用；'+shown+'。看板管理共 '+catalog.total+' 张，本页读到 '+names+'；'+conclusion;
}
async function missingBoard(page,name) {
  const manage=page.getByText('看板管理',{exact:true}).filter({visible:true});
  const visible=await page.locator('button:visible').allTextContents().then(t=>t.map(s=>s.trim()).filter(s=>s.endsWith('看板')));
  let catalog;
  if(await manage.count()===1) {
    try{
      await manage.click({timeout:4000});
      await page.waitForLoadState('networkidle',{timeout:3500}).catch(()=>{});
      const total=await page.getByText(/^看板总数\s*\d+$/).filter({visible:true}).first().innerText({timeout:6000});
      const table=page.locator('#container-wrap table:visible').filter({has:page.getByText('看板名称',{exact:true})});
      await table.first().waitFor({timeout:6000});
      const names=await table.first().locator('tbody tr').evaluateAll(rows=>rows.filter(r=>r.cells.length>=3).map(r=>r.cells[0].innerText.trim()));
      catalog={total:Number(total.match(/\d+$/)[0]),names};
    }catch{ /* The visible board tabs remain direct evidence if the registry cannot be opened. */ }
  }
  const error=Error(missingBoardMessage(name,visible,catalog));
  if(catalog && catalog.total===catalog.names.length && !catalog.names.includes(name))error.code='BOARD_ABSENT';
  return error;
}

async function readData(page, spec = {}, {includeIndicators=false, alternateBoard, prepareView, preserveCells=false,pageWindow,onPage,analysisFloor} = {}) {
  const startedAt=new Date().toISOString();
  const {report, start, end, maxPages = Infinity} = spec;
  validate(spec,analysisFloor);
  const [path] = reports[report];
  let event = await loaded(page, report, () => page.goto(base + path, {waitUntil:'domcontentloaded'}));
  let board = report === 'analysis' ? spec.board ?? boards[0] : undefined;
  if (board) {
    const button = name => page.getByRole('button', {name, exact:true});
    if (board==='短视频标准看板' && alternateBoard==='短视频看板' && !await button(board).isVisible() && await button(alternateBoard).isVisible())
      board = alternateBoard;
    const choice = button(board);
    if(!await choice.isVisible()) throw await missingBoard(page,board);
    if (!(await choice.getAttribute('class')).includes('font-semibold'))
      event = await loaded(page, report, () => choice.click());
  }
  if (prepareView) await prepareView(page, {report, board});
  if (spec.analysisFilters !== undefined) event = await selectAnalysisFilters(page, spec.analysisFilters);
  const changeDate = start && (await dateInput(page,true).inputValue() !== start || await dateInput(page,false).inputValue() !== end);
  const ids = spec.id?.split(',').map(s=>s.trim());
  const orderIds = report==='orders'&&ids?.every(id=>/^\d{10}_\d+$/.test(id))?[...new Set(ids)]:undefined;
  if (changeDate || spec.name || spec.id || spec.status || (prepareView && report === 'orders')) {
    event = await loaded(page, report, async () => {
      if (changeDate) await selectDates(page, start, end);
      if (report === 'orders' || report === 'plans') await orderFilters(page, report, spec);
    },{orderIds});
  }
  const applied = {start:(await dateInput(page,true).inputValue()) || null, end:(await dateInput(page,false).inputValue()) || null};
  const rows = [], seen = new Set(), notices = [];
  let pagesRead = 0, platformRows = 0, complete = false, columns,capturedAt;
  const rowCells = preserveCells ? [] : undefined;
  const rowDimensions = board ? [] : undefined;
  const rowIndicators = board && includeIndicators ? [] : undefined;
  const firstTotal = event.total;
  const initialEvent=event;
  const firstPage=pageWindow?.from||1;
  if(!Number.isSafeInteger(firstPage)||firstPage<1)throw Error('分页起点不合法');
  if(firstPage>1){
    const pager=page.locator('.finder-ui-desktop-pagination:visible').filter({has:page.getByRole('link',{name:'下一页',exact:true})}).first();
    const input=pager.locator('input.finder-ui-desktop-pagination__input[type=number]');
    const jump=pager.getByRole('link',{name:'跳转',exact:true});
    const link=page.getByRole('link',{name:String(firstPage),exact:true}).filter({visible:true});
    if(await input.count()===1&&await jump.count()===1){
      event=await loaded(page,report,async()=>{await input.fill(String(firstPage));await jump.click();},{turnPage:true,orderIds});
      if(!await pager.getByText(String(firstPage),{exact:true}).first().isVisible())throw Error('官网跳页后当前页码尚未核对');
    }else if(await link.count()===1)event=await loaded(page,report,()=>link.click(),{turnPage:true,orderIds});
    else for(let n=1;n<firstPage;n++){
      const next=page.getByRole('link',{name:'下一页',exact:true});
      if(!await next.isVisible()||await next.getAttribute('aria-disabled')==='true'||/disabled/.test(await next.getAttribute('class')||''))throw Error('历史分页游标已失效，需重新核对订单总数');
      event=await loaded(page,report,()=>next.click(),{turnPage:true,orderIds});
    }
  }
  const analysisScope = board ? {
    requested:spec.analysisFilters, ...initialEvent.detailFilter, summaryFilter:initialEvent.summaryFilter, summaryCapturedAt:initialEvent.summaryCapturedAt,
    selected:await page.locator('[data-label].multi-select-field:visible, .filter-field--promotion-type:visible')
      .evaluateAll(fields => Object.fromEntries(fields.map(f => {
        const values = f.dataset.label ? [...f.querySelectorAll('li.checked [title]')].map(e=>e.title)
          : [...f.querySelectorAll('dt .finder-ui-desktop-form-tag__name')].map(e=>e.innerText.trim());
        return [f.dataset.label || '优先提升目标', values];
      })))
  } : undefined;
  const cards = board ? [...initialEvent.results].filter(([k])=>k!=='3').map(([key, value])=>({type:Number(key), data:value.detailRows})) : undefined;
  const summary = await page.evaluate(() => {
    const standard = [...document.querySelectorAll('.finder-card')].find(c => c.offsetWidth && c.querySelector('h2')?.textContent.trim() === '数据汇总');
    const amounts = standard ? [...standard.querySelectorAll('span.text-xl.font-semibold')] : [];
    const pairs = amounts.map(e=>[e.previousElementSibling?.innerText?.trim(),e.innerText.trim()]);
    if (!standard) for (const e of document.querySelectorAll('span.text-center')) {
      if (!e.offsetWidth || !e.closest('div.items-center.justify-center')) continue;
      const value = e.parentElement.nextElementSibling;
      if (value?.classList.contains('text-2xl')) pairs.push([e.innerText.trim(),value.innerText.trim()]);
    }
    return Object.fromEntries(pairs.filter(([k])=>k));
  });
  const summaryDate = report === 'holistic-orders' ? await page.locator('input[placeholder="请选择日期"]:visible').inputValue() : undefined;
  try {
    for (;;) {
      readWindow.check();
      let data = await tableData(page,preserveCells);
      if(report==='orders'){
        const payload=event.results.get(reports.orders[1]);
        data=await alignedOrderTable(data,payload?.orderList??(Number(payload?.total)===0?[]:undefined),()=>tableData(page,preserveCells));
      }
      if (board) {
        if (JSON.stringify(event.detailFilter?.dimensions)!==JSON.stringify(analysisScope.dimensions) ||
            JSON.stringify(event.detailFilter?.dimFilters)!==JSON.stringify(analysisScope.dimFilters) ||
            event.detailFilter?.deliveryStartTime!==analysisScope.deliveryStartTime || event.detailFilter?.deliveryEndTime!==analysisScope.deliveryEndTime)
          throw Error('翻页期间官网筛选或明细维度发生变化');
        const detail = event.results.get('3')?.detailRows ?? [];
        const dimensions = detail.map(row => row.dimRows);
        try { data=await alignedAnalysisTable(data,dimensions,()=>tableData(page,preserveCells)); }
        catch(e) { throw Error('看板第 '+(pagesRead+1)+' 页：'+e.message); }
        for (const dim of dimensions) {
          const key=JSON.stringify(dim.map(cell=>[cell.id,cell.textValue]).sort((a,b)=>a[0]-b[0]));
          if (seen.has(key) && !notices.includes('翻页期间看板明细维度重复')) notices.push('翻页期间看板明细维度重复');
          seen.add(key);
        }
        rowDimensions.push(...dimensions);
        if (rowIndicators) rowIndicators.push(...detail.map(row=>row.indicatorRows));
      }
      if (preserveCells && columns && JSON.stringify(columns)!==JSON.stringify(data.columns)) throw Error('翻页期间表头发生变化');
      columns = data.columns;
      const key = report === 'orders' ? '订单信息' : report === 'plans' ? '计划信息' : null;
      for (const [i,row] of data.rows.entries()) {
        if (key && row[key]) {
          const identity = data.identities[i];
          const id = identity.at(-1);
          if (seen.has(id)) { if (!notices.includes('翻页期间订单有重复')) notices.push('翻页期间订单有重复'); continue; }
          seen.add(id);
          platformRows++;
          // The website can return all plans for a plan-name search. Verify each requested filter on the returned row.
          if (spec.name && !identity[0].includes(spec.name)) continue;
          if (ids && !ids.includes(id)) continue;
          if (spec.status && !(row['订单状态'] ?? row['计划状态'] ?? '').startsWith(spec.status)) continue;
        } else {
          platformRows++;
        }
        rows.push(row);
        if (rowCells) rowCells.push(data.cells[i]);
      }
      pagesRead++;
      capturedAt=new Date().toISOString();
      if(onPage)await onPage({page:firstPage+pagesRead-1,rows:platformRows,total:firstTotal,capturedAt});
      if (event.total !== firstTotal && !notices.includes('翻页期间总数发生变化')) notices.push('翻页期间总数发生变化');
      if(board&&platformRows===firstTotal){complete=true;break;}
      const next = page.getByRole('link', {name:'下一页',exact:true}).first();
      if (!await next.count() || !await next.isVisible() || await next.getAttribute('aria-disabled') === 'true' ||
          /disabled/.test((await next.getAttribute('class')) ?? '')) { complete = true; break; }
      if (pagesRead >= (pageWindow?.limit||maxPages)) break;
      event = await loaded(page, report, () => next.click(), {turnPage:true,orderIds});
      if (!data.rows.length) throw Error('分页未返回记录，已停止读取');
    }
  } catch(e) {
    if(!readWindow.expired()||!pagesRead)throw e;
    complete=false;notices.push(readWindow.message);
  }
  if (!pageWindow && complete && firstTotal != null && firstTotal !== platformRows) notices.push('表格行数与平台总数不一致');
  const total = spec.name || spec.id || spec.status ? (complete && !notices.length ? rows.length : null) : firstTotal ?? (complete ? rows.length : null);
  return {report, board, analysisScope, date:applied, summaryDate, filters:{name:spec.name,id:spec.id,status:spec.status}, startedAt,capturedAt, total, platformTotal:firstTotal,
    pagesRead,...(pageWindow?{pageWindow:{from:firstPage,to:firstPage+pagesRead-1,last:complete,read:pagesRead>0&&!notices.length}}:{}),
    complete:firstPage===1 && complete && !notices.length, notices, columns, rows, rowCells, rowDimensions, rowIndicators, summary, cards};
}

function verifyBoardScope(data, date, expectedFilters, endDate=date) {
  if (data.date.start!==date || data.date.end!==endDate) throw Error('看板实际统计日期不符');
  const start=Date.parse(date+'T00:00:00+08:00')/1000;
  const end=Date.parse(endDate+'T00:00:00+08:00')/1000+86399;
  for (const scope of [data.analysisScope,data.analysisScope?.summaryFilter]) {
    if(Number(scope?.deliveryStartTime)!==start || Number(scope?.deliveryEndTime)!==end)
      throw Error('看板实际汇总或明细统计日期不符');
    const actual=scope?.dimFilters;
    if (!Array.isArray(actual) || actual.length!==Object.keys(expectedFilters).length ||
      new Set(actual.map(f=>f.filterId)).size!==actual.length || !actual.every(f=>
        f.operator===1 && Array.isArray(f.values) && expectedFilters[f.filterId] &&
        JSON.stringify([...f.values].sort())===JSON.stringify([...expectedFilters[f.filterId]].sort())))
      throw Error('官网看板汇总或明细实际筛选条件与指定范围不一致');
  }
}

module.exports = {readData,orderFilters,verifyBoardScope,alignedAnalysisTable,alignedOrderTable,missingBoardMessage};
