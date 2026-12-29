'use strict';
const path = require('node:path');
const readWindow=require('./read-window.cjs');
const { connect, backgroundPage, writeNewFile, readOrderFields } = require('./promote.cjs');

function measures(indicator = {}) {
  // The detail page returns integer fen. An absent field can mean unavailable.
  const numeric = (key, scale = 1) => {
    const value = indicator[key];
    if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) return null;
    return Number(value) / scale;
  };
  return {
    spendYuan: numeric('cost',100), clicks: numeric('productClickCountPv'), plays: numeric('exposureCount'),
    exposures: numeric('crossSceneExposurePv'), follows: numeric('followCount'),
    directOrders: numeric('feedProductPayPv'), directGmvYuan: numeric('feedProductPayGmv',100),
    directROI: numeric('feedProductPayRoi')
  };
}

async function readMaterials(page, id) {
  const url = new URL('https://channels.weixin.qq.com/promote/pages/platform/short-video/detail');
  url.search = new URLSearchParams({promotionId:id,from:'OrderList'});
  const [r] = await Promise.all([
    page.waitForResponse(res => {
      const target = new URL(res.url());
      return target.origin === url.origin && target.pathname.endsWith('/getFeedPromotionOrderDetail');
    }, {timeout:15000}),
    page.goto(url.href, {waitUntil:'domcontentloaded',timeout:20000})
  ]);
  const {data} = await r.json(), order = data?.order;
  if (!r.ok() || order?.orderInfo?.promotionId !== id || !Array.isArray(order.feedMaterialList))
    throw Error('该笔标准短视频订单明细未返回或编号不符');
  const capturedAt = new Date().toISOString();
  const rows = order.feedMaterialList.map(({finderObject:f, indicator}) => {
    if (!f || !indicator) throw Error('素材识别或指标字段缺失');
    return {
      videoId:f.globalExportId || f.exportId || null, title:f.description || '', author:f.accountInfo?.nickName || '',
      ...measures(indicator)
    };
  });
  const metrics = measures(order.indicator);
  const ids = rows.map(row => row.videoId);
  const verified = ids.length > 0 && ids.every(Boolean) && new Set(ids).size === ids.length;
  const differences = {};
  for (const key of ['spendYuan','clicks','directOrders','directGmvYuan']) {
    if (metrics[key] == null || rows.some(row => row[key] == null)) { differences[key] = null; continue; }
    const diff = Math.round((rows.reduce((n,row) => n+row[key],0) - metrics[key]) * 100) / 100;
    if (diff) differences[key] = diff;
  }
  let settings = {}, planFields, settingsNotice = null;
  try {
    const fields = await readOrderFields(page, id, 3500);
    // Include the delivery options displayed by this account, including custom targeting.
    planFields=Object.fromEntries(Object.entries(fields).filter(([key])=>/定向|人群|年龄|性别|地区|地域|兴趣|城市|投放时段|加热时段|投放时间|加热开始方式|投放方式|加热方式|对标|达人|投放范围/.test(key)));
    const labels = ['优先提升目标', '目标出价', '加热时长', '加热方案', '扣费方式'];
    settings = Object.fromEntries(labels.filter(key => fields[key])
      .map(key => [key, fields[key].replace(/([¥￥])\s+/g, '$1').replace(/\s+/g, ' ').trim()]));
    if (!Object.keys(settings).length) settingsNotice = '官网详情未展示加热参数';
  } catch (error) {
    settingsNotice = '未核实该单加热参数：' + error.message.split('\n')[0];
  }
  return {id, name:order.orderInfo.orderName, capturedAt, metrics, settings, planFields, platformConfig:require('./desktop/order-monitor.cjs').platformConfig(order.orderInfo), settingsNotice, verifiedVideoIds:verified,
    differences, rows};
}
async function run(ids, output) {
  if (!ids.length || !ids.every(id => /^\d{10}_\d+$/.test(id)) || !output) throw Error('用法：node order-videos.cjs 新文件.json 标准短视频订单号 …');
  const browser = await connect();
  let page;
  const orders=[], failures=[];
  try {
    page = await backgroundPage(browser.contexts()[0]);
    await page.goto('https://channels.weixin.qq.com/promote/pages/platform/home',{waitUntil:'domcontentloaded'});
    const account=(await require('./desktop/account-id.cjs').readPageAccount(page)).trim();
    if (account!==(process.env.WX_REPORT_ACCOUNT || '示例企业有限公司')) throw Error('当前企业账户不符');
    const startedAt=new Date().toISOString();
    for (const id of new Set(ids)) {
      try {
        readWindow.check();
        let detail;
        try { detail=await readMaterials(page,id); }
        catch (error) {
          if(error.name!=='TimeoutError') throw error;
          const retryPage=await backgroundPage(browser.contexts()[0]);
          try { detail=await readMaterials(retryPage,id); }
          finally { await retryPage.close().catch(()=>{}); }
        }
        orders.push(detail);
      }
      catch (e) { failures.push({id,message:e.message.split('\n')[0]}); }
    }
    const result={account, startedAt, capturedAt:orders.at(-1)?.capturedAt||new Date().toISOString(),scope:'指定标准短视频订单内的素材，自建单以来累计。',complete:!failures.length, orders, failures};
    await writeNewFile(output,JSON.stringify(result,null,2)+'\n');
    console.log(JSON.stringify({file:path.resolve(output), orders:orders.length, materials:orders.reduce((s,o)=>s+o.rows.length,0), failures}));
  } finally { await page?.close().catch(()=>{}); await browser.close(); }
}
if (require.main===module) run(process.argv.slice(3),process.argv[2]).catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={measures,readMaterials};
