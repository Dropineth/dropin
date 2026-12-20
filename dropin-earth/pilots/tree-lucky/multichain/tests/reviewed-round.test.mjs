import {test} from "node:test";
import {strict as assert} from "node:assert";
import {DatabaseSync} from "node:sqlite";
import {generateKeyPairSync,sign} from "node:crypto";
import {createLab} from "../../vault-lab/svm.mjs";
import {fixtureWallet,unit} from "../../vault-lab/custody.mjs";
import {ReviewedRound} from "../reviewed-round.mjs";
import {approvalBytes} from "../policy.mjs";
import vector from "../../tests/fixtures/42.json" with {type:"json"};

test("one signed beacon, no review holds all 100, revoked review blocked, one atomic split with fresh quorum",async t=>{
  const db=new DatabaseSync(":memory:"),lab=createLab(),t0=1692803481000;
  t.after(()=>db.close());
  const keys=[1,2,3].map(()=>generateKeyPairSync("ed25519"));
  const registry={version:1,keys:keys.map(({publicKey},i)=>({
    keyId:"test-"+i,controlDomain:"custodian-"+i,role:"custodian",independentOfOperator:true,
    publicKey:publicKey.export({format:"der",type:"spki"}).toString("base64url"),
    revoked:false,validAfter:t0-10000,expiresAt:t0+200000,
    eligibility:{membership:"ACTIVE",liveness:true,openChallenge:false,
      verdict:{decision:"PASS",severity:"NONE",finality:"FINALIZED"},
      kya:{active:true,continuity:true,level:"KYA_3_HIGH_ASSURANCE_HUMAN_ANCHOR"}}
  }))};
  let now=t0;
  const options={readRegistry:()=>registry,beacon:async()=>vector,clock:()=>now};
  const reopen=()=>new ReviewedRound(db,lab,1,t0+120000,options);
  const approve=(payload,ids=[0,1])=>({payload,approvals:ids.map(i=>({keyId:registry.keys[i].keyId,
    signature:sign(null,approvalBytes(payload),keys[i].privateKey).toString("base64url")}))});
  let round=reopen();
  assert.throws(()=>round.proposal(),/Awaiting/);
  for(let i=0;i<100;i++)await round.enter("TR-"+String(i+1).padStart(24,"0"),fixtureWallet(lab.users[i].wallet));
  now+=10000;
  assert.equal(await round.tick(),"DRAWN");
  const lock=round.info().proof;
  const p=round.proposal();
  assert.equal(p.winnerSeat,32);
  assert.throws(()=>round.attachReview(approve({...p,winnerAccount:lab.users[2].ata.toBase58()})),/pinned/);
  assert.throws(()=>round.attachReview(approve(p,[0])),/threshold/);
  assert.equal(round.attachReview(approve(p)).paymentAuthorized,false);
  registry.keys[1].revoked=true;registry.version++;
  await assert.rejects(round.tick(),/revocation/);
  assert.equal(round.info().state,"DRAWN");assert.equal(lab.balance(lab.vault),100n*unit);
  assert.equal(round.legs().length,0);
  round=reopen();
  assert.equal(await round.tick(),"DRAWN");
  assert.equal(round.info().proof,lock);
  round.attachReview(approve(round.proposal(),[0,2]));
  now+=30000;
  await assert.rejects(round.tick(),/expired/);
  assert.equal(lab.balance(lab.vault),100n*unit);
  const valid=approve(round.proposal(),[0,2]);
  round.attachReview(valid);
  // A staging error must release the unused nonce, leaving no partial send.
  const stage=round.stage;
  round.stage=()=>{throw Error("local write fault");};
  await assert.rejects(round.tick(),/write fault/);
  assert.equal(lab.balance(lab.vault),100n*unit);
  round.stage=stage;
  const check=round.attachReview(valid);
  assert.equal(await round.tick(),"PAID");
  assert.equal(await reopen().tick(),"PAID");
  assert.equal(round.info().proof,lock);
  assert.equal(round.one("SELECT COUNT(*) AS c FROM tl_local_review_v1").c,1);
  assert.equal(round.one("SELECT payload_hash FROM tl_local_review_v1").payload_hash,check.payloadHash);
  assert.deepEqual(round.legs().map(x=>x.atoms),[70000000,20000000,10000000]);
  assert.equal(new Set(round.legs().map(x=>x.signature)).size,1);
  assert.deepEqual([lab.vault,lab.users[31].ata,lab.planting,lab.operations].map(lab.balance),
    [0n,70n*unit,20n*unit,10n*unit]);
});
