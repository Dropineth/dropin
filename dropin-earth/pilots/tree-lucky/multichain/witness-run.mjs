// One-shot local rehearsal. Real public time beacon, synthetic seats, no settlement.
// Each subprocess owns its own ephemeral test key and SQLite log. They share a host.
import {fork} from "node:child_process";
import {generateKeyPairSync} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import process from "node:process";
import console from "node:console";
import assert from "node:assert/strict";
import {observer} from "./seal-witness.mjs";

const series="dropin-lab-run";
if(process.argv[2]==="worker"&&process.send){
  const index=Number(process.argv[3]);
  const db=new DatabaseSync(join(process.argv[4],"observer-"+index+".sqlite"));
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  process.on("message",({pair,request})=>{
    const receipt=observer(db,series,pair,index,privateKey)(request);
    process.send(receipt);
  });
  process.send({operator:"process-"+index,publicKey:publicKey.export({type:"spki",format:"der"}).toString("base64url")});
}else{
  assert.deepEqual(process.argv.slice(2),["--future"],"Use --future to read the public Quicknet beacon");
  const {WitnessedRound}=await import("./witnessed-round.mjs");
  const {createLab}=await import("../vault-lab/svm.mjs");
  const {fixtureWallet,unit}=await import("../vault-lab/custody.mjs");
  const {dueTime,verifyProof}=await import("../lib/lucky/proof.mjs");
  const dir=mkdtempSync(join(tmpdir(),"tl-witness-"));
  const children=[];
  const receive=child=>new Promise((resolve,reject)=>{
    const done=message=>{
      globalThis.clearTimeout(timer);
      child.off("message",done);child.off("exit",fail);child.off("error",fail);
      if(message)resolve(message);else reject(Error("No witness response"));
    };
    const fail=()=>done(null);
    const timer=globalThis.setTimeout(fail,10000);
    child.once("message",done);child.once("exit",fail);child.once("error",fail);
  });
  let db;
  try{
    const witnesses=await Promise.all([0,1].map(i=>{
      const worker=fork(fileURLToPath(import.meta.url),["worker",String(i),dir],{env:{}});
      children.push(worker);
      return receive(worker);
    }));
    const lab=createLab(),deadline=Date.now()+600000;
    const open=()=>{
      db=new DatabaseSync(join(dir,"round.sqlite"));
      return new WitnessedRound(db,lab,1,deadline,{series,witnesses,
        readRegistry(){throw Error("Review and payout disabled");},
        collect:request=>Promise.all(children.map(worker=>{
          const response=receive(worker);worker.send({request,pair:witnesses});return response;
        }))});
    };
    let r=open();
    for(let i=0;i<100;i++){
      if(i===99)assert.equal(r.info().seal,null);
      await r.enter("TR-"+String(i+1).padStart(24,"0"),fixtureWallet(lab.users[i].wallet));
    }
    const evidence=r.evidence(),due=dueTime(evidence.request.target);
    assert.equal(r.info().state,"WAITING");
    const emitted=Date.now();
    assert.ok(emitted<due);
    console.log(JSON.stringify({simulation:true,emitted,evidence,
      rows:r.entries().map(m=>[m.slot,m.id,m.signature,m.wallet,m.token]),anchor:r.info().anchor}));
    db.close();r=open();
    assert.deepEqual(r.evidence(),evidence);
    await delay(Math.max(0,due+650-Date.now()));
    for(let i=0;i<4&&await r.tick()==="WAITING";i++)await delay(750);
    assert.equal(r.info().state,"DRAWN");
    const proof=JSON.parse(r.info().proof);
    assert.equal(verifyProof(proof,evidence.request.pin),proof.winner);
    assert.equal(lab.balance(lab.vault),100n*unit);
    assert.equal(r.legs().length,0);
    console.log(JSON.stringify({simulation:true,proof,state:r.info().state,syntheticHeld:100,
      paid:false,externalTimestamp:false,leadMs:due-emitted,actualUSDT:null,realUsers:null,trees:null}));
  }finally{
    for(const worker of children)worker.kill();
    if(db?.isOpen)db.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
