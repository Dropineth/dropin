import {oneUSDTAtoms} from "./settlement.ts";

// Hypothetical liquidity only. No wallet, ordering, settlement or approval authority.
// Each balance is present cash in its own account. Never include forecast receipts.
// Pending slots have no result yet. Remove a slot when adding its actual payable.
// Cash decreases at the same time as the corresponding payable when it is paid.
export type Exposure = {
  currency: "USDT";
  decimals: number;
  prizeCash: string;
  unpaidPrizes: string;
  pendingResults: number;
  refundCash: string;
  outstandingRefundLiability: string;
  incrementalRefundLiability: string;
};
function atoms(s:string){
  if(typeof s!=="string" || !/^(0|[1-9][0-9]{0,77})$/.test(s)) throw new Error("Invalid atomic balance");
  return BigInt(s);
}
export function projectCoverage(x:Readonly<Exposure>){
  if(x.currency!=="USDT" || !Number.isSafeInteger(x.pendingResults) || x.pendingResults<0)
    throw new Error("Invalid pool exposure");
  const unit=BigInt(oneUSDTAtoms(x.decimals));
  if(x.decimals<1 || atoms(x.incrementalRefundLiability)>unit)throw new Error("Invalid ticket exposure");
  const maxPrize=BigInt(4)*unit;
  const free=atoms(x.prizeCash)-atoms(x.unpaidPrizes)-BigInt(x.pendingResults)*maxPrize;
  const afterPrize=free-maxPrize;
  const afterRefund=atoms(x.refundCash)-atoms(x.outstandingRefundLiability)-atoms(x.incrementalRefundLiability);
  return {currency:"USDT", freePrizeAtoms:free.toString(),perSlotAtoms:maxPrize.toString(),
    additionalPrizeCapacity:free>0?(free/maxPrize).toString():"0",
    nextPrizeGapAtoms:afterPrize<0?(-afterPrize).toString():"0",
    nextRefundGapAtoms:afterRefund<0?(-afterRefund).toString():"0",
    oneMoreCovered:afterPrize>=0 && afterRefund>=0,
    simulationOnly:true, productionAuthorized:false};
}
