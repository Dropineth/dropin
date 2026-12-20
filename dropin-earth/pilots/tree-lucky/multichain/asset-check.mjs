// Optional public metadata reads only. No wallet connection, signing, balances or broadcasts.
import {TON_USDT_MASTER,TON_USDT_RAW} from "./ton.mjs";
import inventory from "./asset-inventory.json" with {type:"json"};
import process from "node:process";
import assert from "node:assert/strict";
import console from "node:console";

async function get(url,params={}){
  const response=await globalThis.fetch(url,{...params,redirect:"error",signal:globalThis.AbortSignal.timeout(9500)});
  assert.ok(response.ok,"HTTP "+response.status);
  return response.json();
}
async function evm(network,url){
  const row=inventory.assets.find(a=>a.network===network);
  const to=row.assetId;
  async function read(method,params=[]){
    const data=await get(url,{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});
    assert.ok(data.jsonrpc==="2.0"&&data.id===1&&!data.error&&typeof data.result==="string","RPC response");
    return data.result;
  }
  assert.equal(await read("eth_chainId"),"0x"+row.chainId.toString(16));
  const height=await read("eth_blockNumber");
  assert.match(height,/^0x[1-9a-f][0-9a-f]*$/);
  const decimals=await read("eth_call",[{to,data:"0x313ce567"},height]);
  assert.equal(decimals,"0x"+"6".padStart(64,"0"));
  return {network,asset:row.asset,chainId:row.chainId,assetId:to,decimals:6,block:BigInt(height).toString(),url};
}
async function ton(){
  const url="https://toncenter.com/api/v3/jetton/masters";
  const {jetton_masters:rows}=await get(url+"?address="+TON_USDT_MASTER+"&limit=1");
  assert.equal(rows.length,1);
  const [master]=rows;
  assert.equal(master.address.toLowerCase(),TON_USDT_RAW);
  assert.equal(String(master.jetton_content.decimals),"6");
  assert.match(String(master.last_transaction_lt),/^[1-9][0-9]*$/);
  return {network:"TON",asset:"USDT",assetId:TON_USDT_MASTER,decimals:6,
    masterLastTxLt:master.last_transaction_lt,url};
}
const requests={Monad:()=>evm("Monad","https://rpc.monad.xyz"),
  Ethereum:()=>evm("Ethereum","https://ethereum-rpc.publicnode.com"),TON:ton};
await Promise.all(Object.entries(requests).map(async([network,request])=>{
  try{console.log(JSON.stringify({readOnly:true,enabled:false,...await request()}));}
  catch(e){process.exitCode=1;console.error(JSON.stringify({network,enabled:false,error:e.message}));}
}));
