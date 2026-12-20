// Pure, read-only comparison of normalized evidence. No RPC, signatures or admission.
// Trust boundary: a server-issued, single-use order binds wallet + nonce before payment.
// A trusted watcher attaches the exact mined hash and indexes, never a client assertion.
// ERC-20 transfer calldata contains no DropIn order ID. Persist the unique binding separately.
// https://tether.to/en/supported-protocols/
// https://docs.tenet.network/technical-documentation/deployments
// https://docs.monad.xyz/developer-essentials/network-information/tokens-and-bridges
// https://docs.monad.xyz/monad-arch/consensus/block-states
// https://ethereum.org/developers/docs/apis/json-rpc/
const routes = new Map([
  [1, {asset:"USDT",issuerNative:true,token:"0xdac17f958d2ee523a2206206994597c13d831ec7"}],
  [143, {asset:"USDT0",issuerNative:false,token:"0xe7cd86e13ac4309349f30b3435a9d337750fc82d"}],
]);
const transfer="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const amount="1000000";
const amountWord=BigInt(amount).toString(16).padStart(64,"0");
const word=address=>address.slice(2).padStart(64,"0");
const valid=(value,size)=>typeof value==="string" && value.length===size+2 &&
  /^0x[0-9a-f]+$/.test(value) && !/^0x0+$/.test(value);
const integer=(n,min=0)=>Number.isSafeInteger(n)&&n>=min;
function requireEvidence(ok,why){ if(!ok)throw Error("EVM observation held: "+why); }
function provider(p){
  const url=new globalThis.URL(p.endpoint);
  requireEvidence(url.protocol==="https:" && !url.username && !url.password &&
    typeof p.operator==="string" && /^[a-z0-9-]{1,64}$/i.test(p.operator),"provider identity");
  return [p.operator.toLowerCase(),url.hostname.toLowerCase().replace(/\.$/,"")];
}
// Addresses and hashes are lowercase hex. Numeric fields are normalized safe integers.
// block is the canonical header/body at the receipt height fetched by NUMBER after
// finality. The evidence adapter is responsible for authenticating both node responses.
function observe(o,asset,p){
  const {tx,receipt:r,block,finality:f}=p;
  requireEvidence(p.chainId===o.chainId && tx.chainId===o.chainId &&
    p.token===asset.token && p.decimals===6,"network or token");
  requireEvidence(f.tag==="finalized" && integer(f.height,1) && valid(f.hash,64) &&
    f.height>=o.blockNumber && (f.height!==o.blockNumber||f.hash===o.blockHash) &&
    (f.height===o.blockNumber||f.hash!==o.blockHash),"finalized head");
  // Monad finality alone fixes ordering. Wait until execution outputs are verified too.
  if(o.chainId===143){
    requireEvidence(integer(o.executionDelay,1) && f.executionDelay===o.executionDelay &&
      f.verifiedHeight===f.height-o.executionDelay && f.verifiedHeight>=o.blockNumber,
    "verified execution");
  }
  requireEvidence(integer(p.latestHeight,1) && p.latestHeight>=f.height &&
    integer(p.confirmations,1) && p.confirmations===p.latestHeight-o.blockNumber+1 &&
    p.confirmations>=o.minConfirmations,"confirmation count");
  requireEvidence(block.number===o.blockNumber && block.hash===o.blockHash &&
    Array.isArray(block.transactions) && block.transactions[o.transactionIndex]===o.txHash &&
    block.transactions.filter(h=>h===o.txHash).length===1,"canonical inclusion");
  requireEvidence(tx.hash===o.txHash && tx.nonce===o.nonce &&
    tx.value==="0" && tx.input==="0xa9059cbb"+word(o.recipient)+amountWord &&
    tx.from===o.wallet && tx.to===asset.token,"direct token transfer");
  requireEvidence(r.status===1 && r.from===o.wallet && r.to===asset.token &&
    r.transactionHash===o.txHash && Array.isArray(r.logs)&&r.logs.length===1,"receipt");
  const log=r.logs[0];
  requireEvidence([tx,r,log].every(x=>x.blockHash===o.blockHash&&x.blockNumber===o.blockNumber&&
    x.transactionIndex===o.transactionIndex),"block and transaction coordinates");
  requireEvidence(log.transactionHash===o.txHash && log.logIndex===o.logIndex && log.removed===false &&
    log.address===asset.token && log.data==="0x"+amountWord && Array.isArray(log.topics) &&
    log.topics.length===3 && log.topics[0]===transfer && log.topics[1]==="0x"+word(o.wallet) &&
    log.topics[2]==="0x"+word(o.recipient),"exact transfer event");
}
export function verifyEvmEntry(o,providers){
  const asset=routes.get(o.chainId);
  requireEvidence(asset && asset.asset===o.asset && asset.token===o.token && o.decimals===6 &&
    o.atoms===amount && valid(o.wallet,40) && valid(o.recipient,40) &&
    new Set([o.wallet,o.recipient,asset.token]).size===3,"asset and parties");
  requireEvidence(typeof o.orderId==="string" && /^TR-[0-9A-F]{24}$/.test(o.orderId) &&
    integer(o.roundNo,1) && integer(o.firstBlock,1) && integer(o.lastBlock,1) &&
    integer(o.blockNumber,1) && o.firstBlock<=o.blockNumber && o.blockNumber<=o.lastBlock &&
    integer(o.nonce) && integer(o.transactionIndex) && integer(o.logIndex) &&
    integer(o.minConfirmations,1) && valid(o.txHash,64) && valid(o.blockHash,64),"order binding");
  requireEvidence(Array.isArray(providers)&&providers.length===2,"two providers");
  const [a,b]=providers.map(provider);
  requireEvidence(a[0]!==b[0] && a[1]!==b[1],"independent providers");
  for(const p of providers)observe(o,asset,p);
  const [x,y]=providers.map(p=>p.finality);
  requireEvidence((x.height===y.height)===(x.hash===y.hash),"conflicting finalized head");
  const [txs,other]=providers.map(p=>p.block.transactions);
  requireEvidence(txs.length===other.length && new Set(txs).size===txs.length &&
    Array.from(txs).every((h,i)=>valid(h,64)&&h===other[i]),"conflicting canonical block");
  return Object.freeze({status:"OBSERVED",creditGranted:false,orderId:o.orderId,roundNo:o.roundNo,
    chainId:o.chainId,...asset,atoms:amount,decimals:6,wallet:o.wallet,recipient:o.recipient,
    nonce:o.nonce,blockNumber:o.blockNumber,blockHash:o.blockHash,transactionIndex:o.transactionIndex,
    txHash:o.txHash,logIndex:o.logIndex,eventKey:"eip155:"+o.chainId+":"+o.txHash+":"+o.logIndex});
}
// Compare a complete observation set, not deltas. An order is unique across chains.
// Rebuild on every call. The caller must enforce the same constraints durably.
export function verifyEvmBatch(items){
  const claims=new Map(),unique=new Map(),blocks=new Map();
  for(const {order,providers} of items){
    const row=verifyEvmEntry(order,providers),binding=JSON.stringify(row);
    const block=row.chainId+":"+row.blockNumber;
    const canonical=JSON.stringify([row.blockHash,providers[0].block.transactions]);
    requireEvidence(!blocks.has(block)||blocks.get(block)===canonical,"conflicting block");
    blocks.set(block,canonical);
    // These routes require EIP-155 chain binding. Hold same-hash observations
    // across networks for investigation even if order IDs are distinct.
    for(const k of ["order:"+row.orderId,row.eventKey,"tx:"+row.txHash,
      "nonce:"+row.chainId+":"+row.wallet+":"+row.nonce,
      "slot:"+block+":"+row.transactionIndex,"log:"+block+":"+row.logIndex]){
      requireEvidence(!claims.has(k)||claims.get(k)===binding,"conflicting order or transfer");
      claims.set(k,binding);
    }
    unique.set(row.orderId,row);
  }
  return Object.freeze([...unique.values()]);
}
