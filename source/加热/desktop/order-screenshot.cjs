'use strict';

const {jpegFrame,maxParts,maxShotBytes}=require('./notice-image.cjs');
const pagerSelector='.finder-ui-desktop-pagination,.pagination,[role="navigation"][aria-label*="分页"]';
const stampHeight=40;
const body='#container-wrap';
const screenCSS=`
  body *:not(:has(#container-wrap)):not(#container-wrap):not(#container-wrap *){visibility:hidden!important}
  :is(html,body,body :has(#container-wrap)){overflow:visible!important;max-height:none!important;height:auto!important;transform:none!important}
  html{padding-top:40px!important} #container-wrap{overflow:visible!important;height:auto!important;max-height:none!important;transform:none!important}
  #container-wrap :is(aside,nav:not(:has([aria-label*="页"],.finder-ui-desktop-pagination,.pagination)):not(.finder-ui-desktop-pagination):not(.pagination):not([aria-label*="分页"]),[role=banner],[role=dialog],dialog,iframe,.weui-desktop-dialog,
    [class*="qrcode" i],[class*="qr-code" i],[class*="cashier" i],[data-shot-omit]){display:none!important}
  [data-shot-stamp]{position:absolute!important;display:block!important;visibility:visible!important;box-sizing:border-box!important;
    height:40px!important;background:#fff!important;color:#222!important;padding:6px 10px!important;border-bottom:1px solid #ddd!important;
    z-index:2147483647!important;font:600 16px/27px sans-serif!important;white-space:nowrap!important;pointer-events:none!important}`;

// Only the isolated read-only worker is restyled, retaining the site's own text, material rows, charts and images.
async function expandLayout(page,id){
  await page.locator(body).evaluate((root,id)=>{
    if(getComputedStyle(root).display==='contents')root.style.setProperty('display','flow-root','important');
    for(let box=root;box;box=box.parentElement){
      if(['fixed','sticky','absolute'].includes(getComputedStyle(box).position)){
        box.style.setProperty('position','relative','important');box.style.setProperty('inset','auto','important');
      }
    }
    for(const el of root.querySelectorAll('[data-order-id],[data-promotion-id]')){
      const other=el.dataset.orderId||el.dataset.promotionId;
      if(/^\d{10}_\d+$/.test(other)&&other!==id)el.setAttribute('data-shot-omit','');
    }
    for(const el of root.querySelectorAll('section,article,.finder-card,tr')){
      const heading=el.querySelector(':scope > :is(h1,h2,h3,header,.finder-card-title)');
      const title=heading?.textContent||(!el.childElementCount&&el.textContent)||'';
      if(/^(?:其他内容|其他订单|推荐订单)$/.test(title.trim()))el.setAttribute('data-shot-omit','');
    }
    for(const img of root.querySelectorAll('canvas,img,svg')){
      if(!img.checkVisibility({visibilityProperty:true}))continue;
      for(let box=img;box&&box!==root;box=box.parentElement){
        if(box.innerText?.length>160)break;
        if(/扫码(?:确认)?(?:支付|登录)|微信扫码确认|收银台|付款码|支付二维码|登录二维码/.test(box.innerText||'')){
          box.setAttribute('data-shot-omit','');break;
        }
      }
    }
    for(const el of root.querySelectorAll('*')){
      if(!el.checkVisibility({visibilityProperty:true}))continue;
      const style=getComputedStyle(el);
      if(style.position==='fixed'){el.setAttribute('data-shot-omit','');continue;}
      if(style.position==='sticky')el.style.setProperty('position','static','important');
      if(el.matches('img[loading=lazy]')){el.setAttribute('data-shot-lazy','');el.loading='eager';}
      if(el.matches('img,canvas,video,svg,svg *'))continue;
      if(el.clientHeight>0&&el.scrollHeight>el.clientHeight+1&&/auto|scroll|hidden|clip/.test(style.overflowY)){
        el.style.setProperty('max-height','none','important');el.style.setProperty('height','auto','important');
        el.style.setProperty('overflow-y','visible','important');el.style.setProperty('-webkit-line-clamp','unset','important');
      }
      if(el.clientWidth>0&&el.scrollWidth>el.clientWidth+1&&/auto|scroll|hidden|clip/.test(style.overflowX)){
        const width=el.scrollWidth;
        el.style.setProperty('max-width','none','important');el.style.setProperty('overflow-x','visible','important');
        if(el.scrollWidth>el.clientWidth+1)el.style.setProperty('width',width+'px','important');
      }
    }
    // A foreign order in an isolated table is redacted. If its container also holds this order, stop the capture.
    const texts=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let text;
    while((text=texts.nextNode())){
      const ids=text.nodeValue.match(/\b\d{10}_\d+\b/g);
      if(!ids?.some(other=>other!==id)||!text.parentElement?.checkVisibility({visibilityProperty:true}))continue;
      const region=text.parentElement.closest('tr,section,article,.finder-card');
      if(!region||region.innerText.includes(id))throw Error('详情同时显示另一原单，无法安全截取完整内容');
      region.setAttribute('data-shot-omit','');
    }
  },id);
  await page.waitForFunction(()=>document.fonts.status==='loaded'&&
    [...document.querySelectorAll('#container-wrap [aria-busy="true"],#container-wrap .finder-ui-desktop-loading')].every(el=>!el.checkVisibility({visibilityProperty:true})),null,{timeout:8000});
}

function pageContents(pager){
  const section=pager.closest('.finder-card,.metrics-panel,section,article')||pager.parentElement;
  const range=document.createRange();range.selectNodeContents(section);
  const copy=range.cloneContents();
  copy.querySelectorAll('.finder-ui-desktop-pagination,.pagination,[role="navigation"][aria-label*="分页"]').forEach(e=>e.remove());
  return copy.textContent.trim();
}

async function screenshotTile(page,cdp,clip){
  async function capture(){
    const {visualViewport,cssVisualViewport}=await cdp.send('Page.getLayoutMetrics');
    const zoom=cssVisualViewport.zoom||1;
    if(zoom===1)return page.screenshot({clip,fullPage:true,type:'jpeg',quality:82,scale:'css',animations:'disabled',timeout:10000});
    // Chromium's native clip is in DIP, whereas DOM boxes are in CSS pixels at the account's site zoom.
    const nativeClip={x:clip.x*zoom,y:clip.y*zoom,width:clip.width*zoom,height:clip.height*zoom,
      scale:cssVisualViewport.clientWidth/visualViewport.clientWidth};
    const {data}=await cdp.send('Page.captureScreenshot',{format:'jpeg',quality:82,clip:nativeClip,captureBeyondViewport:true});
    return Buffer.from(data,'base64');
  }
  let timer;
  try{
    return await Promise.race([capture(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('官网详情分片截图 timeout（10 秒）')),10000);})]);
  }finally{clearTimeout(timer);}
}

async function captureDetailPages(page,{sourceId,videos,check}){
  const parts=[];let capturedAt,totalBytes=0;
  const cdp=await page.context().newCDPSession(page);
  const captured=new Set(),normalize=text=>text.replace(/\s/g,'');
  const names=new Map();for(const v of videos)names.set(v.title,(names.get(v.title)||0)+1);
  async function take(region){
    check();
    await expandLayout(page,sourceId);
    if(await region.locator('[data-shot-lazy],[data-src],[data-lazy-src],.lazyload').count()){
      const {top,height}=await region.evaluate(el=>({top:el.getBoundingClientRect().top+scrollY,height:el.scrollHeight}));
      if(height>maxParts*1250)throw Error('官网详情超出完整截图范围，无法加载所有延迟显示的内容');
      for(let offset=0;offset<height;offset+=850){
        check();await page.evaluate(y=>window.scrollTo(0,y),top+offset);
        await require('node:timers/promises').setTimeout(35);
      }
      await page.evaluate(()=>window.scrollTo(0,0));
    }
    await region.evaluate(async el=>{
      const images=[...el.querySelectorAll('img')].filter(i=>i.checkVisibility({visibilityProperty:true})&&
        (i.currentSrc||i.hasAttribute('src')||i.hasAttribute('srcset')));
      if(images.length){
        let timer;
        try{
          await Promise.race([Promise.all(images.map(img=>img.decode())),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),7000);})]);
        }catch{throw Error('官网详情中有图片未完整加载，已停止本次截图');}
        finally{clearTimeout(timer);}
      }
      for(const grid of el.querySelectorAll('[aria-rowcount]')){
        const count=Number(grid.getAttribute('aria-rowcount'));
        if(count>grid.querySelectorAll('[role=row],tr').length&&!grid.closest('.finder-card,section,article')?.querySelector('.finder-ui-desktop-pagination,.pagination,[aria-label*="分页"]'))
          throw Error('官网明细仍有未展开的虚拟表格行，无法验证截图完整');
      }
    });
    const measure=(el,{body,stampHeight,position})=>{
      const root=el.closest(body);
      if(position)root.style.setProperty('transform','none','important');
      let r=el.getBoundingClientRect();
      const dx=Math.max(0,-Math.floor(r.left+scrollX)),dy=Math.max(0,stampHeight-Math.floor(r.top+scrollY));
      if(position&&(dx||dy)){
        // The official layout can start above the stamp or left of the document. Keep those pixels inside the clip.
        const zoom=root.currentCSSZoom||1;
        root.style.setProperty('transform','translate('+Math.ceil(dx/zoom)+'px,'+Math.ceil(dy/zoom)+'px)','important');
        r=el.getBoundingClientRect();
      }
      const left=r.left+scrollX,top=r.top+scrollY,zoom=el.currentCSSZoom||1;
      return {x:Math.floor(left),y:Math.floor(top),
        width:Math.ceil(left+Math.max(r.width,el.scrollWidth*zoom))-Math.floor(left),
        height:Math.ceil(top+Math.max(r.height,el.scrollHeight*zoom))-Math.floor(top),text:el.innerText};
    };
    const metrics=await region.evaluate(measure,{body,stampHeight,position:true});
    const {x,y,width,height}=metrics;
    const text=normalize(metrics.text);
    for(const [i,v] of videos.entries())if(v.videoId&&text.includes(v.videoId)||v.title&&text.includes(normalize(v.title))&&names.get(v.title)===1)captured.add(i);
    if(x<0||y<stampHeight||width<=0||height<=0)throw Error('官网详情可见范围异常，无法完整截图（左 '+x+'、上 '+y+'，宽 '+width+'、高 '+height+'）');
    if(Math.ceil(width/1600)*Math.ceil(height/1250)+parts.length>maxParts)throw Error('官网详情内容超过 '+maxParts+' 张的单单上限，本次未保存不完整截图');
    const tileHeight=Math.ceil(height/Math.ceil(height/1250)),tileWidth=Math.ceil(width/Math.ceil(width/1600));
    for(let dy=0;dy<height;dy+=tileHeight){
      for(let dx=0;dx<width;dx+=tileWidth){
        check();
        const partAt=new Date();capturedAt||=partAt;
        const local=partAt.toLocaleString('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'});
        const clip={x:x+dx,y:y+dy-stampHeight,width:Math.min(tileWidth,width-dx),height:Math.min(tileHeight,height-dy)+stampHeight};
        await page.evaluate(({clip,stamp})=>{
          let label=document.querySelector('[data-shot-stamp]');
          if(!label){label=document.createElement('div');label.setAttribute('data-shot-stamp','');document.documentElement.append(label);}
          label.textContent=stamp;Object.assign(label.style,{top:clip.y+'px',left:clip.x+'px',width:clip.width+'px'});
        },{clip,stamp:'原单 '+sourceId+'　北京时间 '+local+'　·　第 '+(parts.length+1)+' 张'});
        const bytes=await screenshotTile(page,cdp,clip);
        try{
          const frame=jpegFrame(bytes);
          if(frame.width!==clip.width||frame.height!==clip.height)throw Error('官网截图边界发生变化，未保存裁切后的原图');
          totalBytes+=bytes.length;
          if(totalBytes>maxShotBytes)throw Error('本单官网详情原图超过 32 MiB，未保存不完整截图');
          parts.push({bytes,width:frame.width,height:frame.height,capturedAt:partAt.toISOString()});
        }catch(error){bytes.fill(0);throw error;}
      }
    }
    const after=await region.evaluate(measure,{body,stampHeight,position:false});
    if(Object.keys(metrics).some(key=>metrics[key]!==after[key]))throw Error('截图期间官网详情内容或尺寸发生变化，未保存不完整截图');
  }
  try{
    await page.addStyleTag({content:screenCSS});
    const root=page.locator(body);
    await expandLayout(page,sourceId);
    const more=root.getByText(/^(展开全部素材|展开更多素材|展开素材明细|展开全部视频)$/).filter({visible:true});
    for(const button of await more.all())await button.click({timeout:3000});
    await take(root);
    const pagers=root.locator(pagerSelector).filter({visible:true});
    for(let i=0,n=await pagers.count();i<n;i++){
      const pager=pagers.nth(i),seen=new Set();
      while(true){
        const next=pager.getByRole('link',{name:'下一页',exact:true}).or(pager.getByRole('button',{name:'下一页',exact:true}));
        if(!await next.count()){
          if(/^(?:1|1\s*\/\s*1(?:页)?|共\s*1\s*页)$/.test((await pager.innerText()).trim()))break;
          throw Error('官网分页缺少可核验的下一页入口，无法确认详情已截完整');
        }
        if(await next.isDisabled()||/disabled/.test(await next.getAttribute('class')||'')||await next.getAttribute('aria-disabled')==='true')break;
        const href=await next.getAttribute('href');
        if(href&&!href.startsWith('#')&&!/^javascript:\s*(?:void\s*\(0\))?\s*;?$/i.test(href)){
          const target=new URL(href,page.url()),original=new URL(page.url());
          if(target.origin!==original.origin||target.pathname!==original.pathname||target.searchParams.getAll('promotionId').join()!==sourceId)
            throw Error('官网分页目标不在当前原单，已停止截图');
        }
        check();
        const previous=await pager.evaluate(pageContents);
        if(!previous||seen.has(previous))throw Error('官网详情分页重复或未返回数据，截图不完整');
        seen.add(previous);
        await next.click({timeout:3000});
        await require('node:timers/promises').setTimeout(50);
        const until=Date.now()+5000;
        while(await pager.evaluate(pageContents)===previous){
          check();if(Date.now()>=until)throw Error('官网详情翻页后未取得新的明细内容');
          await require('node:timers/promises').setTimeout(100);
        }
        const region=pager.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," finder-card ") or self::section or self::article][1]');
        await take(await region.count()?region:root);
      }
    }
    if(videos.length>1&&captured.size<videos.length){
      await root.evaluate((el,videos)=>{
        const panel=document.createElement('section');panel.dataset.shotMaterials='';
        Object.assign(panel.style,{background:'white',color:'#222',padding:'20px',font:'16px/1.5 sans-serif',overflowWrap:'anywhere'});
        const h=document.createElement('h2');h.textContent='官网原单接口返回的素材明细 · '+videos.length+' 条';panel.append(h);
        for(const [i,v] of videos.entries()){
          const heading=document.createElement('strong');heading.textContent=(i+1)+'. '+(v.title||'官网未提供标题');panel.append(heading);
          const p=document.createElement('p');p.textContent=[v.author&&'作者 '+v.author,v.videoId&&'素材编号 '+v.videoId,...Object.entries(v.metrics||{}).filter(e=>e[1]!=null).map(([k,n])=>k+' '+n)].filter(Boolean).join('　');panel.append(p);
        }
        el.append(panel);
      },videos);
      await take(root.locator('[data-shot-materials]'));
    }
    check();
    return {sourceId,capturedAt:capturedAt.toISOString(),parts,...(parts.length===1?parts[0]:{})};
  }catch(error){for(const p of parts)p.bytes.fill(0);throw error;}
  finally{await cdp.detach().catch(()=>{});}
}
module.exports={captureDetailPages};
