// Synthetic-only durable journal. The local runtime and signers must survive a journal reopen.
import { PublicKey } from "@solana/web3.js";
import { makeProof, snapshot, targetAfter, dueTime, verifyProof } from "../lib/lucky/proof.mjs";
import { getBeacon } from "../lib/lucky/quicknet.mjs";
import { digest, unit, check, checkWallet, sponsor, quote, route, outflow, witness, txid, outcome } from "./custody.mjs";

const schema=`
CREATE TABLE IF NOT EXISTS tl_round(
 n INTEGER PRIMARY KEY, vault TEXT UNIQUE NOT NULL, routing TEXT NOT NULL,
 state TEXT NOT NULL, deadline INTEGER NOT NULL, hold INTEGER NOT NULL DEFAULT 0,
 seal TEXT, proof TEXT, anchor TEXT, paid TEXT
);
CREATE TABLE IF NOT EXISTS tl_move(
 k TEXT PRIMARY KEY,n INTEGER NOT NULL,kind TEXT NOT NULL,signature TEXT UNIQUE NOT NULL,
 state TEXT NOT NULL,plan TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS tl_pending ON tl_move(n) WHERE state='PENDING';
CREATE TABLE IF NOT EXISTS tl_attempt(
 signature TEXT PRIMARY KEY,k TEXT NOT NULL,result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tl_entry(
 id TEXT PRIMARY KEY, signature TEXT UNIQUE NOT NULL, n INTEGER NOT NULL, slot INTEGER NOT NULL,
 wallet TEXT NOT NULL, token TEXT NOT NULL, refunded TEXT UNIQUE,
 UNIQUE(n,slot),CHECK(slot BETWEEN 1 AND 100)
);
CREATE TABLE IF NOT EXISTS tl_leg(
 n INTEGER NOT NULL,leg TEXT NOT NULL,account TEXT NOT NULL,atoms INTEGER NOT NULL,
 signature TEXT NOT NULL,ix INTEGER NOT NULL,PRIMARY KEY(n,leg),UNIQUE(signature,ix)
);`;
const flatten=rows=>rows.map(r=>[r.slot,r.id,r.signature,r.wallet,r.token]);
const dollars=[70,20,10];
const labels=["PRIZE","PLANTING_RESERVED","OPERATIONS_GROSS"];

export class LabRound {
  constructor(db,lab,n,deadline,{clock=Date.now,beacon=getBeacon}={}){
    check(Number.isSafeInteger(n)&&n>0&&Number.isSafeInteger(deadline)&&deadline>0,"Invalid terms");
    this.db=db;this.lab=lab;this.n=n;this.clock=clock;this.beacon=beacon;
    db.exec("PRAGMA busy_timeout=5000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;"+schema);
    const binding=route(lab);
    this.write(()=>{
      if(!this.info()){
        if(n>1){
          const previous=this.one("SELECT * FROM tl_round WHERE n=?",n-1);
          check(previous && (previous.anchor || previous.state==="REFUNDED"),"Previous round still pending");
        }
        check(lab.balance(lab.vault)===0n,"Nonempty new vault");
        this.run("INSERT INTO tl_round(n,vault,routing,deadline,state) VALUES(?,?,?,?,'OPEN')",
          n,lab.vault.toBase58(),binding,deadline);
      }
      const r=this.info();
      check(r.routing===binding && r.deadline===deadline,"Route or deadline drift");
    });
  }
  one(sql,...params){return this.db.prepare(sql).get(...params);}
  run(sql,...params){return this.db.prepare(sql).run(...params);}
  write(fn){
    this.db.exec("BEGIN IMMEDIATE");
    try{const r=fn();this.db.exec("COMMIT");return r;}
    catch(e){this.db.exec("ROLLBACK");throw e;}
  }
  info(){return this.one("SELECT * FROM tl_round WHERE n=?",this.n);}
  entries(){return this.db.prepare("SELECT * FROM tl_entry WHERE n=? ORDER BY slot").all(this.n);}
  legs(){return this.db.prepare("SELECT * FROM tl_leg WHERE n=? ORDER BY ix").all(this.n);}
  pending(){return this.one("SELECT * FROM tl_move WHERE n=? AND state='PENDING'",this.n);}
  freeze(){this.run("UPDATE tl_round SET hold=1 WHERE n=?",this.n);}
  guard(){
    const r=this.info();
    check(!r.hold && r.routing===route(this.lab),"Round frozen or route changed");
    return r;
  }
  // Keep the lock and the payout binding separate. v4 proves the number; v5 also
  // commits the exact wallet, order, token destination and signed funding record.
  lock(rows,sealed){
    const base={round_no:this.n,sealed,beacon_round:targetAfter(sealed),roster:JSON.stringify(rows.map(r=>r.id))};
    const pin=snapshot(base);
    const root=digest(["DropIn:TL5",this.info().routing,pin.commitment,flatten(rows)]);
    return {base,root,pin:pin.commitment};
  }
  locked(){
    const r=this.guard(),s=JSON.parse(r.seal);
    const rows=this.entries();
    check(s && rows.length===100 && rows.every((item,i)=>item.slot===i+1&&!item.refunded) &&
      JSON.stringify(this.lock(rows,s.base.sealed))===r.seal,"Changed membership");
    if(r.anchor){
      const mark=this.one("SELECT * FROM tl_move WHERE k=?","lock:"+this.n);
      check(mark?.state==="OK" && mark.signature===r.anchor && JSON.parse(mark.plan).root===s.root &&
        outcome(this.lab,r.anchor)==="OK","Missing local seal receipt");
    }
    return s;
  }
  // Each job has one unique key. Record its signature and expected deltas before sending.
  // Never reissue an unknown send. Reconcile it against the original runtime first.
  stage(k,kind,tx,plan){
    const id=txid(tx);
    check(!this.pending(),"Transfer in doubt");
    check(!this.one("SELECT 1 FROM tl_attempt WHERE signature=?",id),"A fresh blockhash is required");
    this.run("INSERT INTO tl_move VALUES(?,?,?,?,'PENDING',?)",k,this.n,kind,id,JSON.stringify(plan));
    this.run("INSERT INTO tl_attempt VALUES(?,?,'PENDING')",id,k);
    return tx;
  }
  dispatch(tx){
    const p=this.pending();
    check(p && p.signature===txid(tx),"Not the recorded transaction");
    this.guard();
    try{this.lab.send(tx);}catch(e){
      if(outcome(this.lab,p.signature)==="FAILED")this.reconcile();
      throw e;
    }
    this.reconcile();
  }
  reconcile(){
    return this.write(()=>{
      const p=this.pending();
      if(!p)return;
      const plan=JSON.parse(p.plan);
      const r=this.info();
      check(r.routing===route(this.lab),"Route changed");
      const result=outcome(this.lab,p.signature);
      check(result!=="UNKNOWN","Transfer in doubt");
      for(const [address,before,after] of plan.deltas){
        check(this.lab.balance(new PublicKey(address))===BigInt(result==="OK"?after:before),"Unreconciled custody");
      }
      this.run("UPDATE tl_attempt SET result=? WHERE signature=?",result,p.signature);
      if(result==="FAILED"){
        this.run("DELETE FROM tl_move WHERE k=?",p.k);
        return;
      }
      if(p.kind==="ENTRY"){
        this.run("INSERT INTO tl_entry VALUES(?,?,?,?,?,?,NULL)",plan.id,p.signature,this.n,plan.slot,plan.wallet,plan.source);
        if(plan.slot===100){
          // Fix the time when the sponsor admitted the last signed transaction.
          // A lost acknowledgement must not move the beacon into the future.
          const seal=this.lock(this.entries(),plan.admitted);
          this.run("UPDATE tl_round SET state='LOCKING',seal=? WHERE n=?",JSON.stringify(seal),this.n);
        }
      }else if(p.kind==="SEAL"){
        // A local memo is a rehearsal witness, never an independent timestamp.
        const s=JSON.parse(r.seal);
        const late=this.clock()<s.base.sealed || this.clock()>=dueTime(s.base.beacon_round);
        this.run("UPDATE tl_round SET state='WAITING',anchor=?,hold=MAX(hold,?) WHERE n=?",p.signature,late?1:0,this.n);
      }else if(p.kind==="SPLIT"){
        for(const [i,[address,atoms]] of plan.legs.entries()){
          this.run("INSERT INTO tl_leg VALUES(?,?,?,?,?,?)",this.n,labels[i],address,atoms,p.signature,i);
        }
        this.run("UPDATE tl_round SET state='PAID',paid=? WHERE n=?",p.signature,this.n);
      }else if(p.kind==="REFUND"){
        this.run("UPDATE tl_entry SET refunded=? WHERE id=? AND n=?",p.signature,plan.id,this.n);
        if(!this.one("SELECT 1 FROM tl_entry WHERE n=? AND refunded IS NULL",this.n))
          this.run("UPDATE tl_round SET state='REFUNDED' WHERE n=?",this.n);
      }else throw Error("Unknown job");
      this.run("UPDATE tl_move SET state='OK' WHERE k=?",p.k);
    });
  }
  async enter(id,wallet){
    const l=this.lab;
    const prior=this.one("SELECT * FROM tl_entry WHERE id=?",id);
    if(prior){
      check(prior.n===this.n&&prior.wallet===wallet.publicKey.toBase58(),"Conflicting order");
      return prior.signature;
    }
    const checkOpen=()=>{
      const r=this.guard();
      check(r.state==="OPEN" && this.clock()<r.deadline && !this.pending(),"Round unavailable");
    };
    checkOpen();
    const owner=new PublicKey(wallet.publicKey);
    const proposal=quote(l,this.n,id,owner).tx;
    const fixedMessage=proposal.serializeMessage();
    const signed=await wallet.signTransaction(proposal);
    check(signed && signed.serializeMessage().equals(fixedMessage),"Wallet changed request");
    const tx=this.write(()=>{
      checkOpen();
      check(!this.one("SELECT id FROM tl_entry WHERE id=?",id),"Already entered");
      const slot=this.entries().length+1;
      check(slot<=100,"Full");
      const {tx,source}=sponsor(l,this.n,id,owner,signed);
      const before=l.balance(source),pot=l.balance(l.vault);
      check(before>=unit && pot===BigInt(slot-1)*unit,"Unmatched funding");
      const admitted=this.clock();
      check(admitted<this.info().deadline,"Order window closed");
      return this.stage("in:"+id,"ENTRY",tx,{id,slot,admitted,wallet:owner.toBase58(),source:source.toBase58(),
        deltas:[[source.toBase58(),String(before),String(before-unit)],[l.vault.toBase58(),String(pot),String(pot+unit)]]});
    });
    this.dispatch(tx);
    if(this.info().state==="LOCKING")this.anchor();
    return txid(tx);
  }
  anchor(){
    const tx=this.write(()=>{
      const r=this.guard();
      if(r.state!=="LOCKING")return;
      const s=this.locked();
      if(this.clock()<s.base.sealed||this.clock()>=dueTime(s.base.beacon_round)){this.freeze();return;}
      check(this.lab.balance(this.lab.vault)===100n*unit,"Vault below or above target");
      return this.stage("lock:"+this.n,"SEAL",witness(this.lab,s.root,s.base.beacon_round),{root:s.root,deltas:[]});
    });
    if(tx)this.dispatch(tx);
  }
  transfer(k,kind,legs,extra,expected){
    const l=this.lab;
    const total=legs.reduce((v,[,a])=>v+BigInt(a),0n);
    check(l.balance(l.vault)===expected && expected>=total,"Unmatched custody balance");
    const deltas=[[l.vault.toBase58(),String(expected),String(expected-total)]];
    for(const [address,atoms] of legs){
      const before=l.balance(new PublicKey(address));
      deltas.push([address,String(before),String(before+BigInt(atoms))]);
    }
    return this.stage(k,kind,outflow(l,legs,k),{...extra,legs,deltas});
  }
  split(){
    const tx=this.write(()=>{
      const r=this.guard(),l=this.lab;
      if(r.state==="PAID")return;
      check(r.state==="DRAWN"&&r.anchor,"Unverified draw");
      const s=this.locked(),proof=JSON.parse(r.proof);
      const winner=verifyProof(proof,s.pin);
      const entry=this.entries()[winner-1];
      check(proof.members[winner-1]===entry.id,"Seat mismatch");
      checkWallet(l,new PublicKey(entry.wallet),new PublicKey(entry.token));
      const addresses=[entry.token,l.planting.toBase58(),l.operations.toBase58()];
      check(new Set(addresses).size===3,"Overlapping recipients");
      return this.transfer("split:"+this.n,"SPLIT",addresses.map((a,i)=>[a,Number(unit)*dollars[i]]),
        {root:s.root,winner},100n*unit);
    });
    if(tx)this.dispatch(tx);
  }
  refundOne(){
    const tx=this.write(()=>{
      const r=this.guard();
      check(["OPEN","REFUNDING"].includes(r.state) && !r.seal && this.clock()>=r.deadline,"Not refundable");
      const remaining=this.entries().filter(e=>!e.refunded);
      this.run("UPDATE tl_round SET state=? WHERE n=?",remaining.length?"REFUNDING":"REFUNDED",this.n);
      if(!remaining.length)return;
      const entry=remaining[0];
      checkWallet(this.lab,new PublicKey(entry.wallet),new PublicKey(entry.token));
      return this.transfer("refund:"+entry.id,"REFUND",[[entry.token,Number(unit)]],{id:entry.id},BigInt(remaining.length)*unit);
    });
    if(tx)this.dispatch(tx);
  }
  // Called by an unattended worker. No browser, payout request or client-supplied winner.
  async tick(){
    if(this.pending())this.reconcile();
    if(this.info().hold)return "HELD";
    if(this.info().state==="LOCKING")this.anchor();
    const r=this.info();
    if(r.hold)return "HELD";
    if(["OPEN","REFUNDING"].includes(r.state) && this.clock()>=r.deadline)this.refundOne();
    if(r.state==="WAITING"){
      const s=this.locked(),target=s.base.beacon_round;
      if(this.clock()<dueTime(target))return "WAITING";
      let b;
      try{b=await this.beacon(target);}catch(e){if(e.code==="BEACON_PENDING")return "WAITING";throw e;}
      const proof=makeProof(s.base,b);
      this.write(()=>{
        const now=this.guard();
        if(now.state!=="WAITING")return;
        check(now.anchor && this.locked().root===s.root && this.clock()>=dueTime(target),"Changed seal");
        this.run("UPDATE tl_round SET state='DRAWN',proof=? WHERE n=? AND state='WAITING' AND hold=0",JSON.stringify(proof),this.n);
      });
    }
    if(this.info().state==="DRAWN")this.split();
    return this.info().state;
  }
}
