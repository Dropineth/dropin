// In-process synthetic ledger only. Nothing is broadcast. All signing keys are
// ephemeral fixtures, never external signers or a real custody arrangement.
import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  ACCOUNT_SIZE, MINT_SIZE, MULTISIG_SIZE, TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction, createFreezeAccountInstruction,
  createInitializeAccount3Instruction, createInitializeMint2Instruction,
  createInitializeMultisigInstruction, createMintToCheckedInstruction,
  createThawAccountInstruction, getAssociatedTokenAddressSync, unpackAccount,
} from "@solana/spl-token";
import { Buffer } from "node:buffer";
import bs58 from "bs58";

const memoId = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

function allocate(svm, feePayer, key, space) {
  return SystemProgram.createAccount({
    fromPubkey: feePayer, newAccountPubkey: key.publicKey,
    lamports: Number(svm.minimumBalanceForRentExemption(BigInt(space))),
    space, programId: TOKEN_PROGRAM_ID,
  });
}

function makeTokenAccount({svm, mint, payer, send}, owner) {
  const key = Keypair.generate();
  const tx = new Transaction({feePayer: payer.publicKey, recentBlockhash: svm.latestBlockhash()}).add(
    allocate(svm, payer.publicKey, key, ACCOUNT_SIZE),
    createInitializeAccount3Instruction(key.publicKey, mint, owner),
  );
  tx.sign(payer, key);
  send(tx);
  return key.publicKey;
}

// A fresh account separates the next round while preserving all existing claims.
export function createNextVault(lab) {
  return {...lab, vault: makeTokenAccount(lab, lab.authority)};
}

export function createLab(n = 101) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 1000) throw new RangeError("Invalid fixture size");
  const svm = new LiteSVM().withSigverify(true).withTransactionHistory(8192n);
  const payer = Keypair.generate();
  const issuer = Keypair.generate();
  const mintKey = Keypair.generate();
  const multisigKey = Keypair.generate();
  const mint = mintKey.publicKey;
  const authority = multisigKey.publicKey;
  const signers = Array.from({length: 3}, () => Keypair.generate());
  const feePayer = payer.publicKey;
  const grant = svm.airdrop(feePayer, 10_000_000_000n);
  if (!grant || grant instanceof FailedTransactionMetadata) throw new Error("Local fee funding failed");

  function send(tx) {
    if (!(tx instanceof Transaction)) throw new Error("Expected a signed legacy transaction");
    const result = svm.sendTransaction(tx);
    if (result instanceof FailedTransactionMetadata) {
      throw new Error("LiteSVM rejected transaction: " + result.err().toString());
    }
    return bs58.encode(result.signature());
  }

  function submit(instructions, extraSigners = []) {
    const tx = new Transaction({feePayer, recentBlockhash: svm.latestBlockhash()}).add(...instructions);
    tx.sign(payer, ...extraSigners);
    return send(tx);
  }

  submit([
    allocate(svm, feePayer, mintKey, MINT_SIZE),
    createInitializeMint2Instruction(mint, 6, issuer.publicKey, issuer.publicKey),
    allocate(svm, feePayer, multisigKey, MULTISIG_SIZE),
    createInitializeMultisigInstruction(authority, signers.map(s => s.publicKey), 2),
  ], [mintKey, multisigKey]);

  const ledger = {svm, mint, payer, send};
  const vault = makeTokenAccount(ledger, authority);
  const planting = makeTokenAccount(ledger, Keypair.generate().publicKey);
  const operations = makeTokenAccount(ledger, Keypair.generate().publicKey);
  const users = Array.from({length: n}, () => {
    const wallet = Keypair.generate();
    const ata = getAssociatedTokenAddressSync(mint, wallet.publicKey);
    submit([
      createAssociatedTokenAccountInstruction(feePayer, ata, wallet.publicKey, mint),
      createMintToCheckedInstruction(mint, ata, issuer.publicKey, 1_000_000n, 6),
    ], [issuer]);
    return {wallet, ata};
  });

  function balance(pubkey) {
    const account = unpackAccount(pubkey, svm.getAccount(pubkey));
    if (!account.mint.equals(mint)) throw new Error("Unexpected fixture mint");
    return account.amount;
  }

  let freezeAction = 0;
  function freeze(pubkey, frozen) {
    if (typeof frozen !== "boolean") throw new TypeError("Expected a boolean freeze state");
    const instruction = frozen ? createFreezeAccountInstruction : createThawAccountInstruction;
    submit([
      new TransactionInstruction({programId: memoId, keys: [], data: Buffer.from("lab-state-" + (++freezeAction))}),
      instruction(pubkey, mint, issuer.publicKey),
    ], [issuer]);
  }

  return {svm, mint, vault, authority, planting, operations, payer, signers, users, balance, send, freeze};
}
