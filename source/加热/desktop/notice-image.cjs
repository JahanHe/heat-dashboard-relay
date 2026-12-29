'use strict';

// The screenshot producer is Chromium. Accept its 8-bit grayscale/RGB JPEG frames.
function jpegFrame(bytes){
  const invalid=()=>Error('计划截图 JPEG 格式、文件大小或尺寸无效');
  if(!Buffer.isBuffer(bytes)||bytes.length<20||bytes.length>=2*1024*1024||
    bytes.readUInt16BE(0)!==0xffd8||bytes.readUInt16BE(bytes.length-2)!==0xffd9)throw invalid();
  let frame;
  for(let pos=2;pos+4<bytes.length-2;){
    if(bytes[pos++]!==0xff)throw invalid();
    while(bytes[pos]===0xff)pos++;
    if(pos+3>bytes.length-2)throw invalid();
    const marker=bytes[pos++],length=bytes.readUInt16BE(pos);
    if(length<2||pos+length>bytes.length-2)throw invalid();
    if([0xc0,0xc1,0xc2].includes(marker)){
      if(frame||length<11)throw invalid();
      const height=bytes.readUInt16BE(pos+3),width=bytes.readUInt16BE(pos+5),components=bytes[pos+7];
      if(bytes[pos+2]!==8||![1,3].includes(components)||length!==8+components*3||!width||!height)throw invalid();
      frame={width,height,components};
    }
    if(marker===0xda){
      if(!frame||length<8||length!==6+2*bytes[pos+2]||pos+length>=bytes.length-2)throw invalid();
      return frame;
    }
    pos+=length;
  }
  throw invalid();
}

const maxParts=64,maxShotBytes=32*1024*1024;
const shotParts=shot=>shot?.parts??[shot];
function discardShot(shot){
  if(Buffer.isBuffer(shot?.bytes))shot.bytes.fill(0);
  if(Array.isArray(shot?.parts))for(const part of shot.parts)if(Buffer.isBuffer(part?.bytes))part.bytes.fill(0);
}
module.exports={jpegFrame,maxParts,maxShotBytes,shotParts,discardShot};
