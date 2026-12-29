'use strict';
const assert=require('node:assert/strict');
const {chromium}=require(process.env.HOME+'/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const p=await browser.newPage({viewport:{width:1920,height:963}});
  await p.clock.setFixedTime(new Date('2026-12-28T11:00:00+08:00'));
  const row={id:'1_1',videoId:'a',author:'甲',title:'样本',productId:'1',c:10000,p:2000,sales:1,gmv:16900,netGmv:16900,netSales:1,clicks:10,imps:100};
  const goods={at:Date.parse('2026-12-28T09:20:00+08:00'),start:'2026-12-21',monday:'2026-12-28',end:'2026-12-28',
   orders:[{id:row.id,name:'测试',status:'加热中',goal:'商品成交'}],
   costs:[{date:'2026-12-28',id:row.id,c:40000},{date:'2026-12-27',id:row.id,c:5000},{date:'2026-12-21',id:row.id,c:10000}],
   rows:[{...row,date:'2026-12-28',c:12000},{...row,date:'2026-12-28',videoId:'b',productId:'2',author:'乙',p:6000,c:27900},
    {...row,date:'2026-12-27',c:5000},{...row,date:'2026-12-21',imps:900}]};
  const data={accounts:[{k:1,name:'公司',channel:'测试',wx:'123'},{k:2,name:'其他户',wx:'987'}],tasks:[{t:1,k:1,name:'测试课',goods,productId:'1'}],batches:[],orders:[]};
  const state={revision:1,days:2,minutes:30,current:{k:1,id:'123',checked:1}};
  const posts=[];
  let payments={rows:[],groups:[],codes:[]};
  await p.route('**/*',r=>{
   const path=new URL(r.request().url()).pathname;
   if(path==='/payments'){
    const q=new URL(r.request().url()).searchParams;
    assert(!q.has('t'));
    if(q.get('action')==='counts')return r.fulfill({json:[{k:1,n:payments.rows.length},{k:2,n:1}]});
    return r.fulfill({json:payments});
   }
   if(path==='/data'&&new URL(r.request().url()).searchParams.has('videos'))return r.fulfill({json:[row,{...row,videoId:'b',author:'乙'}]});
   if(path==='/data')return r.fulfill({json:data});
   if(r.request().method()==='POST'){
    const q=new URL(r.request().url()).searchParams;
    posts.push([path,q.get('k'),q.get('minutes')]);
    if(path==='/start'){state.running=true;state.minutes=+q.get('minutes');state.nextFull=Date.now()+state.minutes*60000}
    if(path==='/stopFull')state.running=false;
    return r.fulfill({json:state});
   }
   if(path==='/state')return r.fulfill({json:state});
   if(['/','/app.js','/panel.js'].includes(path))return r.fulfill({path:__dirname+(path==='/'?'/index.html':path)});
   return r.abort();
  });
  p.setDefaultTimeout(4000);
  await p.goto('http://127.0.0.1:17863/');
  const tile=k=>p.locator('[data-scope=product][data-metric="'+k+'"]');
  assert.equal(await tile('gmv').locator('b').innerText(),'¥169.00');
  assert.equal(await tile('cpm').locator('b').innerText(),'¥60.00');
  assert.equal(await tile('c').locator('b').innerText(),'¥120.00');
  assert.equal(await p.locator('.metric').count(),6);
  assert.doesNotMatch(await p.innerText('#taskCards'),/商品点击(?!率)|曝光|关联计划总消耗|计划合计/);
  const delta=k=>tile(k).locator('.delta').innerText();
  const uniform=()=>p.locator('.metric').evaluateAll(items=>{
   const size=x=>parseFloat(getComputedStyle(x).fontSize);
   const boxes=items.map(x=>x.getBoundingClientRect());
   return items.every((x,i)=>{
    const number=x.querySelector('.number b'),r=number.getBoundingClientRect();
    return Math.abs(boxes[i].width-boxes[0].width)<1&&Math.abs(boxes[i].height-boxes[0].height)<1&&
     r.right<=boxes[i].right&&r.left>=boxes[i].left&&size(number)>=4*size(x.querySelector('.delta'));
   });
  });
  assert(await uniform());
  assert.match(await delta('c'),/昨日全天.*↑ 140.0%/s);
  const tone=k=>tile(k).locator('.delta strong').getAttribute('class');
  assert.equal(await tone('c'),'neutral');
  assert.equal(await tone('cpm'),'badTrend');
  assert.equal(await tone('roi'),'badTrend');
  assert(await p.locator('.metric').evaluateAll(items=>items.every(x=>
    getComputedStyle(x).backgroundColor==='rgb(255, 255, 255)'&&
    Number(getComputedStyle(x.querySelector('.number b')).fontWeight)<=550)));
  await tile('c').click();
  assert.match(await p.innerText('.comparison'),/09:20.*120.00.*2026-12-27.*50.00.*昨日全天/s);
  assert.doesNotMatch(await p.innerText('.comparison'),/2026-12-27 09:20/);
  await p.click('#closeInsight');
  assert(await p.evaluate(()=>{
   const rects=['h2','.light','.dateRange','[data-period=today]'].map(q=>document.querySelector('.heading '+q).getBoundingClientRect());
   return Math.max(...rects.map(r=>r.top))<Math.min(...rects.map(r=>r.bottom));
  }));
  assert.equal(await p.isVisible('#insight'),false);
  await tile('ctr').click();
  assert.match(await p.innerText('#insight .related'),/商品点击数 10.*商品曝光数 100/s);
  await p.click('#closeInsight');await tile('c').click();
  assert.doesNotMatch(await p.innerText('#insight'),/商品点击数|商品曝光/);
  await p.click('#insight details:has([data-allocation]) summary');await p.click('[data-allocation]');
  assert.equal(await p.innerText('#insight .focusValue'),'¥400.00');
  assert.equal(await p.locator('.author tbody>tr').count(),2);
  assert.match(await p.locator('.author tbody>tr').first().innerText(),/乙.*300.00/s);
  await p.locator('.author button').first().click();
  await p.locator('.video button').first().click();
  assert(await p.isVisible('.video .plan'));
  await p.keyboard.press('Escape');
  await p.click('[data-period=yesterday]');
  assert.equal(await tile('c').locator('b').innerText(),'¥50.00');
  await p.click('[data-period=last]');
  assert.equal(await tile('ctr').locator('b').innerText(),'2.00%');

  for(const b of await p.locator('.metric').all()){
   await b.click();
   assert.equal(await p.innerText('#insight h2'),(await b.locator('span span').first().innerText())+'详情');
   assert((await b.innerText()).includes(await p.innerText('.focusValue')));
   assert.equal(await p.locator('.trend>div').count(),7);
   await p.click('#closeInsight');
  }
  assert.doesNotMatch(await p.innerText('main'),/订单明细|1_1|原始订单|查看下方详情/);
  assert.equal(await p.locator('#taskCards select:visible').count(),0);
  assert.match(await p.innerText('.warn summary'),/同计划混投 1 笔 · 1 笔仍在投/);
  await p.click('.warn summary');assert.match(await p.innerText('.mismatch'),/乙.*测试/s);
  await p.selectOption('#unit','60');assert.equal(await p.inputValue('#minutes'),'1');
  for(const unit of ['60','1']){
   await p.selectOption('#unit',unit);await p.click('#start');await p.click('#stopFull');
   await p.waitForSelector('#start:visible');
  }
  await p.click('#refresh');await p.waitForSelector('#refresh:enabled');
  assert.deepEqual(posts,[['/start','1','60'],['/stopFull','1',null],['/start','1','1'],['/stopFull','1',null],['/refresh','1',null]]);
  await p.click('#accountSwitch');await p.click('[data-k="2"]');
  assert(await p.isDisabled('#refresh'));assert(await p.isDisabled('#start'));
  await p.click('#accountSwitch');await p.click('[data-k="1"]');
  const t=data.tasks[0],prior={...row,c:24000,imps:200,clicks:10,gmv:0,date:'2026-12-27'};
  t.samples={'2026-12-27':{at:goods.at-86400000+120000,rows:[prior]}};
  t.history=[{start:'2026-12-01',end:'2026-12-20',orders:goods.orders,rows:[{...row,date:'2026-12-14'}],
    weeks:[{start:'2026-12-14',end:'2026-12-20',rows:[{...row,c:30000}]}]},
   {start:'2026-11-01',end:'2026-11-30',orders:goods.orders,rows:[{...row,c:12345678901,date:'2026-11-14'}]},
   {start:'2026-10-01',end:'2026-10-31',orders:[],rows:[]}];
  await p.reload();await p.waitForSelector('.metric');
  assert.equal(await tone('c'),'neutral');assert.equal(await tone('gmv'),'good');
  assert.match(await delta('c'),/昨日同期.*↓ 50.0%/s);assert.match(await delta('gmv'),/↑ 新增/);
  assert.match(await delta('p'),/持平/);assert.match(await delta('ctr'),/↑ 100.0%/);
  assert.equal(await tile('cpm').locator('.delta strong').getAttribute('class'),'good');
  await tile('ctr').click();
  assert.match(await p.innerText('.comparison'),/09:20.*10.00%.*09:22.*5.00%.*5.00 个百分点/s);
  await p.click('#closeInsight');await p.click('[data-period=last]');
  assert.match(await delta('c'),/上上周.*↓ 50.0%/s);
  await p.click('[data-period=week]');assert.match(await delta('c'),/上周整周.*↓ 20.0%/s);
  t.samples['2026-12-21']={at:goods.at-7*86400000,rows:[{...row,c:20000}]};
  await p.reload();await p.click('[data-period=week]');
  assert.match(await delta('c'),/上周同期.*↓ 40.0%/s);
  await p.click('[data-period=month]');assert.equal(await tile('c').locator('b').innerText(),'¥370.00');
  assert.match(await delta('c'),/上月全月.*↓ 100.0%/s);
  assert.equal(await tone('gmv'),'neutral');
  await tile('gmv').click();assert.match(await p.innerText('.comparison'),/2026-11-01 至 2026-11-30.*对比上月全月/s);
  await p.click('#closeInsight');await p.click('[data-period=prevMonth]');
  assert.equal(await tile('c').locator('b').innerText(),'¥123,456,789.01');
  assert.match(await delta('c'),/上上月.*新增/s);assert(await uniform());
  assert(await p.evaluate(()=>parseFloat(getComputedStyle(document.querySelector('[data-metric=c] b')).fontSize)<parseFloat(getComputedStyle(document.querySelector('[data-metric=roi] b')).fontSize)));
  await p.setViewportSize({width:390,height:840});await p.waitForFunction(()=>document.querySelector('.metric').offsetWidth<180);
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert(await uniform());await p.setViewportSize({width:1920,height:963});
  await p.click('[data-period=custom]');await p.fill('[data-edge=from]','2026-12-25');await p.fill('[data-edge=to]','2026-12-27');
  await tile('c').click();assert.match(await p.innerText('.comparison'),/2026-12-22 至 2026-12-24/);
  await p.click('#closeInsight');
  t.history[0].start='2026-12-15';await p.reload();await p.click('[data-period=last]');
  assert.match(await delta('c'),/暂无对比/);
  delete t.samples;
  t.history[1].start='2026-11-02';await p.reload();await p.click('[data-period=month]');
  assert.match(await delta('c'),/暂无对比/);
  delete t.history;
  console.log('六卡等大、长数值缩放、同期时刻、零基数、周报、月度、自选与缺口处理通过');
  goods.orders.push({id:'1_2',name:'另一个计划',materials:[{...row,productId:'2'}]});
  goods.rows=goods.rows.filter(x=>x.productId==='1');
  await p.reload();await p.waitForSelector('.metric');
  assert.doesNotMatch(await p.innerText('.warn summary'),/混投/);
  goods.orders[0].materials=[row,{...row,productId:'3',videoId:'c'}];
  goods.orders[1].materials=[{...row,productId:''}];
  await p.reload();await p.waitForSelector('.metric');
  assert.match(await p.innerText('.warn summary'),/同计划混投 1 笔 · 商品不符或待核 1 笔/);
  goods.orders[0].materials=[row,row];goods.orders.pop();
  await p.reload();await p.waitForSelector('.metric');
  assert.equal(await p.locator('.warn').count(),0);
  t.productId='1,3';goods.orders[0].materials=[row,{...row,productId:'3',videoId:'c'}];
  await p.reload();await p.waitForSelector('.crossLink');assert.match(await p.innerText('.crossLink summary'),/同书多链接 · 1 笔/);
  assert.equal(await p.locator('.warn').count(),0);
  await p.click('[data-pay]');await p.waitForSelector('#payContent p');assert.match(await p.innerText('#payContent'),/0 笔待支付/);await p.click('#payClose');
  t.productId='1';goods.orders[0].materials=[row,row];
  const live={...goods.orders[0],materials:[row,{...row,videoId:'zero',author:'零播放'},{...row,videoId:'other',productId:'2',author:'其他'}]};
  goods.orders=[live,{...live,id:'1_2'},{...live,id:'1_3',goal:'商品 ROI'},{...live,id:'1_4',status:'已结束',materials:[{...row,author:'历史',videoId:'old'}]},{...live,id:'1_5',materials:[live.materials[2]]}];
  data.tasks.push({...data.tasks[0],t:2,productId:'2',name:'第二个任务'});
  await p.setViewportSize({width:1280,height:800});
  await p.reload();await p.waitForSelector('.light.on');
  const counts=id=>p.locator('#task-'+id+' .activity summary b').allTextContents();
  assert.equal(await p.innerText('#task-1 .light'),'3 条计划在投');
  assert.deepEqual(await counts(1),['2','2','2']);
  assert.deepEqual(await counts(2),['2','1','1']);
  assert.equal(await p.locator('#taskCards [data-pay]').count(),0);
  assert.equal(await p.locator('#accountBilling [data-pay]').count(),1);
  payments={rows:[1,2,3,4].map(i=>({id:String(i),t:i%2+1,name:'订单'+i,checked:goods.at,status:'待支付',budget:10000,due:i===3?9000:10000,discount:i===3?1000:0,quick:i===4})),priority:true,codes:[],groups:[['4']]};
  await p.click('#accountPay');await p.waitForSelector('#payContent article');
  assert.equal(await p.locator('#payContent article').count(),1);
  assert.match(await p.innerText('#payMsg'),/免验证首笔/);
  assert.match(await p.innerText('#payContent'),/4 笔待支付.*390.00/);
  payments.rows.pop();payments.priority=false;payments.groups=[['3'],['1','2']];
  await p.click('#payRefresh');await p.waitForSelector('#payContent article:nth-of-type(2)');
  assert.match(await p.innerText('#payContent'),/优惠券.*90.00.*现金合并支付.*2 笔.*200.00/s);
  await p.click('#payClose');
  await p.click('#task-1 .dateToggle');await p.click('#task-1 [data-period=last]');assert.deepEqual(await counts(1),['2','2','2']);
  await p.click('#task-1 .activity summary');
  assert.match(await p.innerText('#task-1 .activity div'),/商品成交 × 2.*商品 ROI × 1.*3 位作者.*3 条视频/s);
  assert(await p.evaluate(()=>document.querySelector('#task-1').offsetTop===document.querySelector('#task-2').offsetTop&&document.querySelector('#accountPicker').getBoundingClientRect().right<document.querySelector('#refreshBar').getBoundingClientRect().left));
  assert(await p.isHidden('#taskPager'));
  for(let id=3;id<=6;id++)data.tasks.push({...t,t:id,productId:'1,2'});
  await p.setViewportSize({width:1920,height:1000});
  await p.reload();await p.waitForSelector('#task-4');
  assert.equal(await p.locator('#taskCards .task').count(),4);
  assert.equal(await p.innerText('#task-4 .light'),'4 条计划在投');
  assert.equal(await p.locator('#task-4 .warn').count(),0);
  assert(await p.evaluate(()=>document.querySelector('#task-3').offsetTop>document.querySelector('#task-1').offsetTop));
  await p.selectOption('#allPeriod','last');
  assert.equal(await p.locator('.task[data-from="2026-12-21"]').count(),4);
  await p.click('#nextTasks');
  assert.equal(await p.locator('.task[data-from="2026-12-21"]').count(),2);
  await p.selectOption('#allPeriod','custom');
  await p.fill('#allFrom','2026-12-25');await p.fill('#allTo','2026-12-27');
  assert.equal(await p.locator('.task[data-from="2026-12-25"][data-to="2026-12-27"]').count(),2);
  await p.click('#task-5 [data-period=today]');
  assert.equal(await p.inputValue('#allPeriod'),'');
  await p.selectOption('#allPeriod','yesterday');
  assert.equal(await p.locator('#taskCards .task').count(),2);
  assert(await p.isDisabled('#nextTasks'));
  await p.click('#prevTasks');assert(await p.isVisible('#task-1'));
  assert.equal(await p.locator('.task[data-from="2026-12-27"]').count(),4);
  data.tasks.length=2;
  for(const o of goods.orders)o.status='已结束';
  await p.reload();await p.waitForSelector('.light');
  assert.equal(await p.locator('.light.on').count(),0);
  assert.deepEqual(await counts(1),['0','0','0']);
  data.tasks.push({t:3,name:'普通任务',k:2,lastAt:goods.at});
  data.orders.push({id:row.id,k:2,taskIds:[3],at:goods.at,day:goods.end,author:'多个视频号',video:true,status:'加热中',goal:'直播预约'});
  await p.reload();await p.click('#accountSwitch');await p.click('[data-k="2"]');
  assert.equal(await p.innerText('#task-3 .light.past'),'上次 1 条计划在投');
  await p.waitForSelector('#accountPay:text-is("待支付 1")');
  await p.click('#accountPay');await p.waitForSelector('#payContent p');
  assert.match(await p.innerText('#payTitle'),/其他户/);
  assert.equal(await p.locator('#payContent [data-ids]').count(),0);
  await p.click('#payClose');
  assert.deepEqual(await counts(3),['1','2','2']);
  console.log('在投灯、同名计划、目标分类、零播放、商品隔离与两栏布局通过');
  console.log('跨日期混投、不同单不合并、未知挂载、零播放、手动及分钟小时按钮、历史户禁用通过');
  console.log('日期切换、跨作者分摊与错挂拆分、比率汇总和各项详情验证通过');
 }finally{await browser.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
