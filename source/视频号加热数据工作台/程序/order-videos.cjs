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
    directROI: numeric('feedProductPayRoi'),netOrders:numeric('feedProductNetPayPv'),
    netGmvYuan:numeric('feedProductNetPayGmv',100),netROI:numeric('feedProductNetPayRoi')
  };}
function product(f){
 const c=f.finderComponent;
 let id='';
 try{const value=new URL(c?.miniAppJumpInfo?.path||'', 'https://local.invalid').searchParams.get('productId');if(/^\d+$/.test(value))id=value}catch{}
 return {productId:id,productName:(c?.wording||'').trim().replace(/^商品[：:]\s*/,''),cart:!!f.flag?.hasShoppingCart};
}
module.exports={measures,product};
