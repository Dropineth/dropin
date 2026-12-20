// Synthetic settlement only. The two review signatures are independent of
// the SPL fixture authority. Neither review signatures nor CAI can spend tokens.
// Use a separate database from the unreviewed vault-lab demo.
import {LabRound} from "../vault-lab/round.mjs";
import {check, digest} from "../vault-lab/custody.mjs";
import {verifyProof} from "../lib/lucky/proof.mjs";
import {consumeWhileStaging,preflight,propose} from "./policy.mjs";

export class ReviewedRound extends LabRound {
  #envelope;
  #read;
  constructor(db,lab,n,deadline,{readRegistry,...opts}){
    check(typeof readRegistry==="function","A trusted registry reader is required");
    super(db,lab,n,deadline,opts);
    this.#read=readRegistry;
  }
  #state(){
    const row=this.guard(), l=this.lab;
    check(row.state==="DRAWN"&&row.anchor&&!this.pending(),"Awaiting a verified draw");
    const seal=this.locked(),proof=JSON.parse(row.proof);
    const winnerSeat=verifyProof(proof,seal.pin);
    const entry=this.entries()[winnerSeat-1];
    check(entry.id===proof.members[winnerSeat-1],"Wrong winning seat");
    const expected={route:row.routing,chain:"solana:litesvm",genesis:"local-synthetic-only",
      asset:l.mint.toBase58(),vault:row.vault,round:row.n,
      proofHash:digest(["TL6",row.anchor,proof]),commitment:seal.root,
      winnerSeat,winnerAccount:entry.token,plantingAccount:l.planting.toBase58(),
      operationsAccount:l.operations.toBase58(),decimals:6,
      prizeAtoms:"70000000",plantingAtoms:"20000000",operationsAtoms:"10000000"};
    return {expected,registry:this.#read()};
  }
  proposal(){
    const {expected,registry}=this.#state(),issuedAt=this.clock();
    return propose(expected,registry,{issuedAt,deadline:issuedAt+30000});
  }
  attachReview(envelope){
    const copy=globalThis.structuredClone(envelope);
    this.#envelope=undefined;
    const receipt=preflight(this.db,copy,()=>this.#state(),this.clock);
    this.#envelope=copy;
    return receipt;
  }
  split(){
    // An unattended worker may poll; no quorum leaves the same draw outstanding.
    if(!this.#envelope)return;
    try{super.split();}finally{this.#envelope=undefined;}
  }
  transfer(k,kind,legs,context,total){
    if(kind==="SPLIT"){
      check(this.#envelope&&this.db.isTransaction,"Review missing");
      const {payload:p}=this.#envelope;
      const expected=[[p.winnerAccount,70000000],[p.plantingAccount,20000000],[p.operationsAccount,10000000]];
      check(k==="split:"+p.round&&total===100000000n&&context.root===p.commitment&&
        context.winner===p.winnerSeat&&JSON.stringify(legs)===JSON.stringify(expected),"Different split");
      const result=consumeWhileStaging(this.db,this.#envelope,()=>this.#state(),this.clock);
      return super.transfer(k,kind,legs,{...context,reviewHash:result.payloadHash},total);
    }
    check(kind==="REFUND","Unknown movement");
    return super.transfer(k,kind,legs,context,total);
  }
}
