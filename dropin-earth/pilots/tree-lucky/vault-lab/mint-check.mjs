// Public token metadata only. No wallet, RPC secrets, live transactions or user accounts.
import { MAINNET_GENESIS, USDT_MINT } from "./mainnet-read.mjs";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import assert from "node:assert/strict";
import console from "node:console";
async function read(method,params){
  const r=await globalThis.fetch("https://api.mainnet.solana.com",{
    method:"POST",headers:{"content-type":"application/json"},
    redirect:"error",signal:globalThis.AbortSignal.timeout(8500),
    body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})
  });
  if(!r.ok)throw Error("Metadata unavailable, HTTP "+r.status);
  const json=await r.json();
  assert.equal(json.id,1);
  assert.equal(json.jsonrpc,"2.0");
  assert.ok(json.result && !json.error);
  return json.result;
}
const genesis=await read("getGenesisHash",[]);
assert.equal(genesis,MAINNET_GENESIS);
const {context,value}=await read("getAccountInfo",[USDT_MINT,{commitment:"finalized",encoding:"jsonParsed"}]);
assert.equal(value.owner,TOKEN_PROGRAM_ID.toBase58());
assert.equal(value.executable,false);
assert.equal(value.data.parsed.type,"mint");
assert.equal(value.data.parsed.info.isInitialized,true);
assert.equal(value.data.parsed.info.decimals,6);
console.log(JSON.stringify({genesis,mint:USDT_MINT,decimals:6,finalizedSlot:context.slot,readOnly:true}));
