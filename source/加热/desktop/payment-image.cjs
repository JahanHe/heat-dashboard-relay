'use strict';

const path=require('node:path'),os=require('node:os');
const jsQR=require('./vendor/jsQR.js');
let bundle;
try{bundle=require.resolve('playwright-core/lib/utilsBundle');}
catch(error){
  if(process.env.WX_WORKBENCH_RELEASE==='1')throw error;
  bundle=path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright-core/lib/utilsBundle.js');
}
const {PNG}=require(bundle);

function decodePaymentImage(src){
  const prefix='data:image/png;base64,',maxBytes=2*1024*1024;
  if(typeof src!=='string'||!src.startsWith(prefix)||src.length>prefix.length+4*Math.ceil(maxBytes/3))throw Error('付款码需要可读取的 PNG 图片');
  const bytes=Buffer.from(src.slice(prefix.length),'base64');
  if(bytes.length<33||bytes.length>maxBytes||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.toString('ascii',12,16)!=='IHDR')throw Error('付款码图片格式无效');
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(width<32||height<32||width>2048||height>2048)throw Error('付款码图片尺寸无法核实');
  const {data}=PNG.sync.read(bytes);
  // Decode what is actually visible against the white payment panel, including transparent pixels.
  for(let i=0;i<data.length;i+=4){
    const alpha=data[i+3]/255;
    if(alpha===1)continue;
    for(let k=0;k<3;k++)data[i+k]=Math.round(255+(data[i+k]-255)*alpha);
    data[i+3]=255;
  }
  const payload=jsQR(data,width,height)?.data?.trim();
  if(!payload)throw Error('图片未能解码为二维码，请重新获取官网原图');
  return {bytes,payload};
}
function checkedPaymentImage(src){return decodePaymentImage(src).bytes;}

// Only the official cashier may receive the token already present in its own QR.
function cashierQrStatus(src,request=fetch){return queryCashierQr(decodePaymentImage(src).payload,request);}
async function queryCashierQr(payload,request){
  let u;try{u=new URL(payload);}catch{return null;}
  if(u.origin!=='https://webeans.my-qcloud.com'||u.pathname!=='/mobile/consume'||u.username||u.password||
    u.searchParams.getAll('token').length!==1||u.searchParams.getAll('type').length!==1)return null;
  const token=u.searchParams.get('token'),type=u.searchParams.get('type');
  if(!token||token.length>4096||!/^\d{1,4}$/.test(type))return null;
  const response=await request('https://webeans.my-qcloud.com/api/consume/queryConsumeSDKInfoStatus',{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(6000),headers:{'content-type':'application/json',referer:'https://webeans.my-qcloud.com/sdk/'},
    body:JSON.stringify({token,type:Number(type)})});
  const json=await response.json(),data=json?.data;
  if(!response.ok||json?.errCode!==0||data?.baseResp?.errCode!==0||![0,1,2,3].includes(data.status))throw Error('官网收银码状态暂未核实');
  return {status:data.status,at:new Date().toISOString()};
}
const readWindowMs=60000;
function applyCashierStatus(record,result){
  record.firstCheckedAt||=result.at;
  record.checkedAt=result.at;record.cashierStatus=result.status;
  // expiresAt limits local display after a fresh query. The SDK returns no official expiry timestamp.
  record.expiresAt=new Date(Date.parse(result.at)+(result.status===0?readWindowMs:0)).toISOString();
}
module.exports={decodePaymentImage,checkedPaymentImage,cashierQrStatus,queryCashierQr,applyCashierStatus};
