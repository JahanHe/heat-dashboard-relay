'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),{gzipSync}=require('node:zlib');
const {compact,orders,read}=require('./audience.cjs');
const {open}=require('./db.cjs');
test('画像的未知项、地域归省与单笔兴趣去重',()=>{
 const x=compact({ageInfo:[{age:5,total:4},{age:0,total:2}],genderInfo:[{gender:2,total:3}],
 cityInfo:[{cityId:440100,total:1},{cityId:440300,total:2},{cityId:0,total:1}],
 interestTagInfo:[{tagName:'知识'},{tagName:'知识'},{tagName:'运动'}]});
 assert.deepEqual(x,{age:{'50岁以上':4,未知:2},gender:{女:3},region:{广东:3,未知或未匹配:1},tags:['知识','运动']});
 assert.throws(()=>compact({ageInfo:[{age:1,total:-1}]}));
});
test('跨月保留订单，按账号和完整编号隔离，混投只在关联商品各计一次',()=>{
 const s=open(':memory:');
 const a={id:'123',name:'甲'},k=s.identify(a);
 const t=s.setTask({k,name:'课'});
 s.sql('insert into products values(?,?,?)').run(t,'1,2','课');
 const task=s.tasks()[0];
 const o={id:'1798041600_123',status:'已结束',day:'2026-12-24',name:'同名',materials:[{productId:'2'},{productId:'3'}]};
 const another={...o,id:'1798041600_124',materials:[{productId:'1'}]};
 const record={productId:'1,2',orders:[o,another,{...o,id:'1798041600_125',materials:[{productId:'4'}]}],at:10};
 s.sql('insert into archive values(?,?)').run('history:'+k+':'+t+':2026-12-01',gzipSync(JSON.stringify(record)));
 assert.equal(orders(s,task,true).length,2);
 s.commit({account:a,at:20,orders:[],source:'测试',taskIds:[t],productRuns:[{t,record:{...record,at:20,orders:[{...o,spent:500}]}}]});
 s.sql('insert into archive values(?,?)').run('audience:999:'+o.id,JSON.stringify({tags:['其他账号']}));
 const result=read(s,task);
 assert.equal(result.length,2);assert.equal(result[0].spent,500);assert(result[0].mixed);assert(!result[1].mixed);assert(!result[0].tags);
 assert.equal(read(s,{...task,k:999}).length,0);
 s.db.close();
});
test('同户已结束且全列一致才复用，变化或在投重读',()=>{
 const s=open(':memory:'),account={id:'123',name:'甲'};
 const o={id:'1798041600_123',status:'已结束',day:'2026-12-24',c:300,fields:{结束消耗时间:'2026-12-24 15:00:00',播放数:77},rows:[{videoId:'v'}],captured:new Date().toISOString()};
 s.commit({account,at:Date.now(),orders:[o],source:'测试'});
 assert.equal(s.settled('123',[o]).length,1);
 assert.equal(s.settled('124',[o]).length,0);
 for(const change of [{c:301},{status:'加热中'},{fields:{...o.fields,播放数:78}}])assert.equal(s.settled('123',[{...o,...change}]).length,0);
 s.db.close();
});
test('并行素材请求按订单号合并，回执不符时中止',async()=>{
 const details=require('./mon21-details.cjs');
 const orders=Array.from({length:6},(_,i)=>({id:'1798041600_'+(i+1),status:'加热中',spend:1,spendEnd:'-'}));
 const url='https://channels.weixin.qq.com/promote/api/web/transfer/MmFinderPromotionApiSvr/getFeedPromotionOrderDetail';
 const reply=id=>({data:{order:{orderInfo:{promotionId:id,actualStartts:1},feedMaterialList:[],indicator:{cost:100}}}});
 const req={url:()=>url,postDataJSON:()=>({promotionId:orders[0].id}),headers:()=>({})};
 let active=0,peak=0,wrong=false;
 const p={goto:async()=>{},waitForResponse:async()=>({request:()=>req,ok:()=>true,json:()=>reply(orders[0].id)}),
  evaluate:async(_,q)=>{
   active++;peak=Math.max(active,peak);
   await new Promise(ok=>setTimeout(ok,q.body.promotionId===orders[1].id?10:1));
   active--;return reply(wrong?'1798041600_999':q.body.promotionId);
  }};
 const run=()=>details({orders},p,'./',[],null,{delay:0});
 const result=await run();
 assert.equal(peak,2);
 assert.deepEqual(result.map(o=>o.id).sort(),orders.map(o=>o.id));
 wrong=true;await assert.rejects(run(),/Expected values/);
});
