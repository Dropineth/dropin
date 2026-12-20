import {test} from "node:test";
import {strict as assert} from "node:assert";
import {generateKeyPairSync} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {observer,validatePair,witnessPin} from "../seal-witness.mjs";
import {WitnessedRound} from "../witnessed-round.mjs";
import {ReviewedRound} from "../reviewed-round.mjs";
import {dueTime} from "../../lib/lucky/proof.mjs";
import {createLab} from "../../vault-lab/svm.mjs";
import {fixtureWallet,unit} from "../../vault-lab/custody.mjs";
import vector from "../../tests/fixtures/42.json" with {type:"json"};

const sealed=1692803481000,due=dueTime(42),series="test-pool";
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),"tl-seal-"));
  const keys=[0,1].map(()=>generateKeyPairSync("ed25519"));
  const pair=keys.map((key,i)=>({operator:"observer-"+i,
    publicKey:key.publicKey.export({type:"spki",format:"der"}).toString("base64url")}));
  const files=[];
  const db=name=>{const d=new DatabaseSync(join(dir,name));files.push(d);return d;};
  t.after(()=>{for(const d of files)if(d.isOpen)d.close();rmSync(dir,{recursive:true,force:true});});
  let now=sealed;
  const clock=()=>now;
  const observe=(i,time=clock)=>observer(db("w"+i),series,pair,i,keys[i].privateKey,time);
  const receipt=pair.map((_,i)=>observe(i));
  const request={series,round:1,sealed,target:42,root:"1".repeat(64),pin:"2".repeat(64),
    route:"3".repeat(64),anchorHash:"4".repeat(64),witnesses:witnessPin(pair)};
  return {pair,request,observe,db,clock,set:n=>now=n,collect:r=>receipt.map(fn=>fn(r))};
}

test("own clock, original receipt after restart, one binding per series and round",t=>{
  const f=fixture(t),r=f.request;
  f.set(sealed-1);
  assert.throws(()=>f.collect(r),/clock/);
  f.set(due-1);
  const receipts=f.collect(r);
  validatePair(r,f.pair,receipts,due-1);
  f.set(due+1000);
  assert.deepEqual(f.observe(0)(r),receipts[0]);
  assert.throws(()=>f.observe(0)({...r,route:"f".repeat(64)}),/conflict/);
  assert.throws(()=>f.observe(0)({...r,round:2}),/missed/);
  assert.throws(()=>validatePair(r,f.pair,receipts,due),/late/);
});
test("two distinct keys and operators, full binding and exact target",t=>{
  const f=fixture(t),r=f.request,rs=f.collect(r),[a,b]=f.pair;
  assert.throws(()=>witnessPin([a,{...b,publicKey:a.publicKey}]),/distinct/);
  assert.throws(()=>witnessPin([a,{...b,operator:a.operator}]),/distinct/);
  for(const altered of [{series:"other"},{round:2},{target:43},{sealed:sealed+1},
    ...["route","root","pin","anchorHash","witnesses"].map(k=>({[k]:"e".repeat(64)}))]){
    assert.throws(()=>validatePair({...r,...altered},f.pair,rs,due-1));
  }
  for(const bad of [[rs[0]],[rs[0],rs[0]],rs.toReversed(),[{...rs[0],observed:sealed+1},rs[1]]])
    assert.throws(()=>validatePair(r,f.pair,bad,due-1));
  assert.throws(()=>f.observe(0)({...r,clientTime:sealed}),/shape/);
});
test("observer rolls back on crossing the deadline during write",t=>{
  const f=fixture(t),ticks=[due-1,due];
  assert.throws(()=>f.observe(0,()=>ticks.shift())(f.request),/write window/);
  f.set(due);
  assert.throws(()=>f.observe(0)(f.request),/missed/);
});

function integration(t,mode){
  const f=fixture(t),lab=createLab();
  let calls=0,queries=0;
  const options={clock:f.clock,readRegistry:()=>{throw Error("no payment review");},series,witnesses:f.pair,
    collect:s=>{
      calls++;
      if(mode==="missing"||(mode==="retry"&&calls===1))
        throw Object.assign(Error("outage"),{code:"WITNESS_UNAVAILABLE"});
      const rs=f.collect(s);
      if(mode==="late")f.set(due);
      return rs;
    },
    beacon:async n=>{queries++;assert.equal(n,42);return vector;}};
  let db=f.db("round");
  const open=(cls=WitnessedRound)=>new cls(db,lab,1,sealed+60000,options);
  const fill=async(r,n)=>{for(let i=1;i<=n;i++)
    await r.enter("TR-"+String(i).padStart(24,"0"),fixtureWallet(lab.users[i-1].wallet));};
  return {...f,open,fill,db,calls:()=>calls,queries:()=>queries,balance:()=>lab.balance(lab.vault),
    reopen(){db.close();db=f.db("round");return open();}};
}
test("old partly filled round cannot acquire a retrospective witness policy",async t=>{
  const f=integration(t,"retry"),r=f.open(ReviewedRound);
  await f.fill(r,1);
  assert.throws(()=>f.open(),/backfill/);
});
test("retry original seal before deadline, persist receipts, verify BLS once, retain all funds",async t=>{
  const f=integration(t,"retry"),r=f.open();
  await f.fill(r,99);
  assert.equal(f.calls(),0);
  assert.equal(await r.tick(),"OPEN");
  await f.fill(r,100);
  assert.equal(f.calls(),1);
  const seal=r.info().seal;
  f.set(due-100);
  assert.equal(await r.tick(),"WAITING");
  const e=r.evidence();
  assert.equal(e.request.target,42);
  assert.equal(f.queries(),0);
  const reopened=f.reopen();
  f.set(due+20);
  assert.deepEqual(reopened.evidence(),e);
  assert.equal(await reopened.tick(),"DRAWN");
  assert.equal(await reopened.tick(),"DRAWN");
  assert.equal(JSON.parse(reopened.info().proof).winner,32);
  assert.equal(reopened.info().seal,seal);
  assert.equal(f.calls(),2);assert.equal(f.queries(),1);
  assert.equal(f.balance(),100n*unit);assert.equal(reopened.legs().length,0);
});
for(const mode of ["missing","late","tamper"])test(mode+" freezes before beacon access, including after journal reopen",async t=>{
  const f=integration(t,mode),r=f.open();
  if(mode==="late")await assert.rejects(f.fill(r,100),/late/);
  else await f.fill(r,100);
  if(mode==="missing")assert.equal(await r.tick(),"AWAITING_WITNESSES");
  if(mode==="tamper")f.db.exec("UPDATE tl_witness_v1 SET receipts='[]'");
  const locked=r.info().seal;
  const reopened=f.reopen();f.set(due);
  if(mode==="tamper")await assert.rejects(reopened.tick(),/incomplete/);
  assert.equal(await reopened.tick(),"HELD");
  assert.equal(reopened.info().seal,locked);assert.equal(reopened.info().proof,null);
  assert.equal(f.queries(),0);assert.equal(f.balance(),100n*unit);assert.equal(reopened.legs().length,0);
});
