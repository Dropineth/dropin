// Exact inventory matching for observation tools. Do not render an asset ID as a payee.
// Decimal precision cannot be inferred from a symbol or a neighbouring chain.
import inventory from "./asset-inventory.json" with {type:"json"};
const required=["network","chainId","asset","identifierType","assetId","tokenId","genesis"];
const rows=globalThis.structuredClone(inventory.assets);
const decision=(reason,asset=null)=>Object.freeze({reason,asset,enabled:false,creditGranted:false});
export function identifyAsset(probe){
  if (!probe||typeof probe!=="object"||Array.isArray(probe))return decision("UNRECOGNIZED");
  const row=rows.find(r=>r.network===probe.network);
  if (!row)return decision("UNRECOGNIZED");
  if(row.status==="deprecated_by_issuer"||row.status==="issuer_usdt_unconfirmed")return decision("DISABLED");
  const same=required.every(field=>{
    const a=row[field],b=probe[field];
    if(field==="assetId"&&row.identifierType==="evm_contract")
      return typeof b==="string"&&/^0x[0-9a-fA-F]{40}$/.test(b)&&a.toLowerCase()===b.toLowerCase();
    return a===b;
  });
  if(!same||!row.assetId||row.enabled!==false)return decision("MISMATCH");
  if(row.decimals==null)return decision("PRECISION_UNCONFIRMED",row.asset);
  if(row.decimals!==probe.decimals)return decision("MISMATCH");
  return decision(row.status==="issuer_listed"?"ISSUER_ID_ONLY":"BRIDGED_ID_ONLY",row.asset);
}
