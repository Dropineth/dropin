import process from "node:process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { verifyProof } from "./lib/lucky/proof.mjs";
const [file,lock] = process.argv.slice(2);
if (!file || !/^[0-9a-f]{64}$/.test(lock || "")) throw Error("Usage: node verify.mjs proof.json digest-saved-at-seal");
const proof=JSON.parse(readFileSync(file,"utf8"));
const winner=verifyProof(proof,lock);
console.log(JSON.stringify({simulation:true,round:proof.round,quicknet:proof.target,winner}));
