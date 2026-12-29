'use strict';
const base='https://channels.weixin.qq.com/promote/pages/platform/';

const accountURL=base+'common-account-info';
const prepareURL='https://channels.weixin.qq.com/promote/api/web/transfer/MMFinderPromotionDspApisvr/getUserPrepare';
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(id);
const route=url=>url.split(/[?#]/)[0];
const loginURL='https://channels.weixin.qq.com/login.html';
function checkRoute(page,expected){
  const actual=route(page.url());
  if(actual===loginURL)throw Object.assign(Error('官网已返回扫码登录页，需重新登录'),{code:'ACCOUNT_LOGIN_REQUIRED'});
  if(actual!==expected)throw Object.assign(Error('官网未停留在预期的账号核验页面'),{code:'ACCOUNT_INFO_REDIRECT'});
}

// Runs in the live account-info document. Both fields come from the same DOM snapshot.
function accountFields(readyOnly){
  const visible=el=>el&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
  const labels=[...document.querySelectorAll('.account-info-label')].filter(visible);
  let ambiguous=false;
  function read(label){
    const matches=labels.filter(el=>el.textContent.replace(/\s+/g,'')===label);
    if(matches.length>1)ambiguous=true;
    const value=matches[0]?.nextElementSibling;
    const text=visible(value)?value.innerText.trim():'';
    return /^(?:[-—…]+|\.{3}|加载中[.…]*)$/.test(text)?'':text;
  }
  const name=read('账号主体'),id=read('加热账号ID');
  if(readyOnly)return ambiguous||name&&id?{name,id,ambiguous}:false;
  const blank=!!document.body&&!document.body.innerText.trim()&&
    ![...document.querySelectorAll('form,img,canvas,iframe,input,button')].some(visible);
  return {name,id,ambiguous,blank};
}
async function readAccountIdentity(page,{accountInfoOnly=false,reloadBlank=true}={}) {
  let name='';
  if(!accountInfoOnly){
    const fromLogin=route(page.url()||'')===loginURL;
    await page.goto(base+'home',{waitUntil:'domcontentloaded'}).catch(e=>{
      if(!fromLogin&&route(page.url())===loginURL)checkRoute(page,base+'home');
      throw e;
    });
    const badge=page.locator('div[title].truncate.text-xl:visible');
    checkRoute(page,base+'home');
    const badges=await badge.count();
    if(badges>1)throw Object.assign(Error('官网首页出现多个账号主体'),{code:'ACCOUNT_IDENTITY_MISMATCH'});
    if(badges===1)name=(await badge.innerText()).trim();
  }
  const frame=page.mainFrame();
  let requests,network=Promise.withResolvers(),fromAPI,redirectedToLogin=false,accountDocumentSeen=false;
  const loginNavigation=Promise.withResolvers();
  function navigation(changed){
    if(changed!==frame)return;
    redirectedToLogin=route(frame.url())===loginURL;
    if(redirectedToLogin)loginNavigation.resolve();
    if(route(frame.url())===accountURL)accountDocumentSeen=true;
    network.resolve(null);
    requests=route(frame.url())===accountURL?new WeakSet():null;
    fromAPI=null;network=Promise.withResolvers();
  }
  function request(req){
    if(!requests||req.method()!=='POST'||!['xhr','fetch'].includes(req.resourceType())||route(req.url())!==prepareURL)return;
    const referer=req.headers().referer;
    if(referer&&route(referer)!==accountURL)return;
    try{if(req.frame()===frame&&route(frame.url())===accountURL)requests.add(req)}catch{}
  }
  async function response(res){
    const own=requests,reply=network;
    if(!own?.has(res.request())||!res.ok())return;
    try{
      const j=await res.json(),data=j?.data,owner=data?.corporateUserInfo?.corporateInfo?.corporateName;
      const failed=[j,j?.baseResp,data,data?.baseResp,data?.resp,data?.resp?.baseResp].some(envelope=>
        [envelope?.errCode,envelope?.errcode,envelope?.err_code,envelope?.ret].some(c=>c!=null&&c!==0&&c!=='0'));
      if(own!==requests||route(frame.url())!==accountURL||failed||
        typeof owner!=='string'||!owner.trim()||!validId(data?.accountId))return;
      fromAPI={name:owner.trim(),id:data.accountId};reply.resolve(fromAPI);
    }catch{}
  }
  function atAccount(){
    checkRoute(page,accountURL);
  }
  async function waitIdentity(timeout){
    atAccount();
    const documentReply=network;
    const dom=page.waitForFunction(accountFields,true,{timeout,polling:250}).then(async handle=>{
      try{return await handle.jsonValue()}finally{await handle.dispose()}
    }).catch(e=>{if(e.name==='TimeoutError')return null;throw e});
    const found=await Promise.race([documentReply.promise,dom]);
    atAccount();
    if(!found)return null;
    const fields=await page.evaluate(accountFields,false);
    atAccount();
    if(documentReply!==network)return null;
    if(found.ambiguous||fields.ambiguous||fields.name&&found.name!==fields.name||fields.id&&found.id!==fields.id||
      fromAPI&&(fromAPI.name!==found.name||fromAPI.id!==found.id)||name&&found.name!==name)
      throw Object.assign(Error('官网账号主体或加热账号 ID 在本次核实中不一致'),{code:'ACCOUNT_IDENTITY_MISMATCH'});
    if(!found.name||!validId(found.id))throw Object.assign(Error('官网未返回可核验的加热账号 ID'),{code:'ACCOUNT_INFO_UNAVAILABLE'});
    return {name:found.name,id:found.id};
  }
  page.on('framenavigated',navigation);page.on('request',request);page.on('response',response);
  try{
    await page.goto(accountURL,{waitUntil:'domcontentloaded'});
    atAccount();
    const first=await waitIdentity(8000);if(first)return first;
    const fields=await page.evaluate(accountFields,false);atAccount();
    if(fields.blank){
      if(!reloadBlank)throw Object.assign(Error('官网账号信息页未完成加载'),{code:'ACCOUNT_INFO_UNAVAILABLE'});
      await page.goto(accountURL,{waitUntil:'domcontentloaded'});
    }
    const checked=await waitIdentity(fields.blank?20000:17000);if(checked)return checked;
    throw Object.assign(Error(fields.blank?'官网账号信息页未完成加载，重新打开后仍未取得主体和加热账号 ID':'官网账号信息页未返回完整主体和加热账号 ID'),{code:'ACCOUNT_INFO_UNAVAILABLE'});
  }catch(e){
    // A failed request may leave the previous login document in place without a new official redirect.
    if(accountDocumentSeen&&!redirectedToLogin&&/Execution context was destroyed|net::ERR_ABORTED|navigation.*interrupted/i.test(e.message)){
      let timer;
      try{await Promise.race([loginNavigation.promise,new Promise(resolve=>{timer=setTimeout(resolve,1000);})]);}
      finally{clearTimeout(timer);}
    }
    if(redirectedToLogin&&route(page.url())===loginURL)checkRoute(page,accountURL);
    throw e;
  }finally{
    requests=null;page.off('response',response);page.off('request',request);page.off('framenavigated',navigation);
  }
}
async function readPageAccount(page) {
  if(!page.url().startsWith(base))throw Error('当前页面不在加热平台官网');
  const badge=page.locator('div[title].truncate.text-xl:visible');
  const matches=await badge.count();
  if(matches>1)throw Error('官网当前显示多个账号主体');
  if(matches===1){const name=(await badge.innerText()).trim();if(name)return name;}
  // 官网收起侧栏时移除企业名。在独立后台页核对主体和 ID，保留原表单和筛选。
  const check=await require('../promote.cjs').backgroundPage(page.context());
  try{return (await readAccountIdentity(check)).name;}
  finally{await check.close();}
}
module.exports={readAccountIdentity,readPageAccount};
