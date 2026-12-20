import test from "node:test";
import assert from "node:assert/strict";
import inventory from "../asset-inventory.json" with {type:"json"};
import {identifyAsset} from "../identify.mjs";

test("inventory cases bind all identifiers and never authorize payment",()=>{
  for(const row of inventory.assets){
    const result=identifyAsset(row);
    assert.equal(result.enabled,false);
    assert.equal(result.creditGranted,false);
    if(!["issuer_listed","cross_chain_representation"].includes(row.status)){
      assert.equal(result.reason,"DISABLED");continue;
    }
    assert.equal(result.asset,row.asset);
    assert.equal(result.reason,row.decimals==null?"PRECISION_UNCONFIRMED":
      row.asset==="USDT"?"ISSUER_ID_ONLY":"BRIDGED_ID_ONLY");
    for(const k of ["chainId","assetId","asset","identifierType","tokenId","genesis"]){
      assert.equal(identifyAsset({...row,[k]:"other"}).reason,"MISMATCH",row.network+" "+k);
    }
    if(row.decimals!=null)assert.equal(identifyAsset({...row,decimals:18}).reason,"MISMATCH");
  }
  assert.equal(identifyAsset({network:"Unlisted"}).reason,"UNRECOGNIZED");
});
