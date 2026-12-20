// Isolated lab only. This runner never upgrades a previously admitted round.
// It retains ReviewedRound's distinct approval requirement for the synthetic split.
import {ReviewedRound} from "./reviewed-round.mjs";
import {sealRequest,validatePair,witnessPin,demand} from "./seal-witness.mjs";
import {dueTime} from "../lib/lucky/proof.mjs";

export class WitnessedRound extends ReviewedRound {
  #pair;
  #series;
  #collect;
  constructor(db,lab,n,deadline,{series,witnesses,collect,...opts}){
    const pair=globalThis.structuredClone(witnesses),pin=witnessPin(pair);
    demand(typeof series==="string"&&/^[a-z0-9][a-z0-9.-]{0,62}$/.test(series)&&typeof collect==="function","configuration");
    super(db,lab,n,deadline,opts);
    this.#pair=pair;this.#series=series;this.#collect=collect;
    this.write(()=>{
      db.exec(`CREATE TABLE IF NOT EXISTS tl_witness_v1(
        n INTEGER PRIMARY KEY,series TEXT NOT NULL,pin TEXT NOT NULL,accepted INTEGER,receipts TEXT
      )`);
      const record=this.#record();
      if(record)demand(record.series===series&&record.pin===pin,"configuration changed");
      else{
        demand(this.info().state==="OPEN"&&!this.pending()&&!this.entries().length,"cannot backfill");
        this.run("INSERT INTO tl_witness_v1(n,series,pin) VALUES(?,?,?)",n,series,pin);
      }
    });
  }
  #record(){return this.one("SELECT * FROM tl_witness_v1 WHERE n=?",this.n);}
  #request(){return sealRequest(this.#series,this.#pair,super.locked(),this.guard());}
  #check(){
    const r=this.#record();
    demand(r&&r.series===this.#series&&r.pin===witnessPin(this.#pair)&&r.receipts!==null,"missing receipt");
    validatePair(this.#request(),this.#pair,JSON.parse(r.receipts),r.accepted);
    demand(this.clock()>=r.accepted,"clock regressed");
  }
  locked(){
    // Recheck on the inherited draw path, on review and before staging the split.
    if(this.info().anchor)this.#check();
    return super.locked();
  }
  evidence(){
    this.#check();
    const {receipts,accepted}=this.#record();
    return {request:this.#request(),witnesses:globalThis.structuredClone(this.#pair),accepted,receipts:JSON.parse(receipts)};
  }
  async #confirm(){
    const r=this.info();
    if(r.hold||r.state!=="WAITING")return;
    if(this.#record()?.receipts!==null){
      try{this.#check();}catch(e){this.freeze();throw e;}
      return;
    }
    const request=this.#request(),due=dueTime(request.target);
    if(this.clock()>=due){this.freeze();return;}
    let pair,timer;
    try{
      const budget=due-this.clock();
      demand(budget>0&&budget<=9000,"invalid clock window");
      pair=await Promise.race([
        new Promise((_,reject)=>{
          timer=globalThis.setTimeout(()=>reject(Error("Seal witness: observer timeout")),budget);
        }),
        this.#collect(globalThis.structuredClone(request)),
      ]);
    }
    catch(e){
      if(e.code!=="WITNESS_UNAVAILABLE"){this.freeze();throw e;}
      if(this.clock()>=due&&!this.#record()?.receipts)this.freeze();
      return;
    }finally{globalThis.clearTimeout(timer);}
    try{
      this.write(()=>{
        if(this.#record()?.receipts!==null){this.#check();return;}
        demand(this.guard().state==="WAITING","state changed");
        const current=this.#request(),accepted=this.clock();
        demand(JSON.stringify(current)===JSON.stringify(request),"seal changed");
        const saved=JSON.stringify(pair);
        validatePair(current,this.#pair,JSON.parse(saved),accepted);
        this.run("UPDATE tl_witness_v1 SET accepted=?,receipts=? WHERE n=? AND receipts IS NULL",accepted,saved,this.n);
        demand(this.clock()<due,"late journal");
      });
    }catch(e){this.freeze();throw e;}
  }
  async enter(...args){
    const sig=await super.enter(...args);
    await this.#confirm();
    return sig;
  }
  async tick(){
    if(this.pending())this.reconcile();
    if(this.info().hold)return "HELD";
    if(this.info().state==="LOCKING")this.anchor();
    await this.#confirm();
    if(this.info().hold)return "HELD";
    if(this.info().state==="WAITING"&&!this.#record()?.receipts)return "AWAITING_WITNESSES";
    return super.tick();
  }
}
