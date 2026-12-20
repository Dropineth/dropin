import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createTransferCheckedInstruction, unpackAccount, unpackMint, unpackMultisig } from "@solana/spl-token";
import bs58 from "bs58";
import { createLab, createNextVault } from "../svm.mjs";

const unit = 1_000_000n;
const memoId = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

function signed(lab, ixs, signers) {
  const tx = new Transaction({
    feePayer: lab.payer.publicKey, recentBlockhash: lab.svm.latestBlockhash(),
  }).add(...ixs);
  tx.sign(lab.payer, ...signers);
  return tx;
}

function entry(lab, id) {
  const { wallet, ata } = lab.users[id];
  return signed(lab, [
    new TransactionInstruction({ programId: memoId, keys: [], data: Buffer.from("fixture-" + id) }),
    createTransferCheckedInstruction(ata, lab.mint, lab.vault, wallet.publicKey, unit, 6),
  ], [wallet]);
}

test("local SPL mint and fee sponsorship, signed memo deposit and signature replay", () => {
  const lab = createLab(2);
  assert.equal(unpackMint(lab.mint, lab.svm.getAccount(lab.mint)).decimals, 6);
  const multisig = unpackMultisig(lab.authority, lab.svm.getAccount(lab.authority));
  assert.deepEqual([multisig.m, multisig.n], [2, 3]);
  for (const u of lab.users) assert.equal(lab.balance(u.ata), unit);
  const tx = entry(lab, 0);
  const sig = lab.send(tx);
  assert.equal(sig, bs58.encode(tx.signature));
  assert.throws(() => lab.send(tx));
  const mismatched = entry(lab, 1);
  mismatched.instructions[0].data = Buffer.from("wrong");
  assert.throws(() => lab.send(mismatched));
  assert.equal(lab.balance(lab.vault), unit);
  assert.equal(lab.balance(lab.users[1].ata), unit);
});

test("100 local SPL deposits, 2-of-3 custody, failed third leg rolls back first two, atomic retry", () => {
  const x = createLab();
  const winner = x.users[66].ata; // Fixed fixture, tests custody in isolation from random selection.
  const balances = () => [x.vault, winner, x.planting, x.operations].map(x.balance);
  for (let i = 0; i < 100; i++) x.send(entry(x, i));
  assert.equal(x.balance(x.users[100].ata), unit);
  const next = createNextVault(x);
  next.send(entry(next, 100));
  assert.equal(next.balance(next.vault), unit);
  const locked = [100n * unit, 0n, 0n, 0n];
  assert.deepEqual(balances(), locked);
  const settlement = (cosigners) => signed(x, [
    [winner, 70n], [x.planting, 20n], [x.operations, 10n],
  ].map(([destination, amount]) => createTransferCheckedInstruction(
    x.vault, x.mint, destination, x.authority, amount * unit, 6,
    cosigners.map(key => key.publicKey),
  )), cosigners);
  assert.throws(() => x.send(settlement(x.signers.slice(0, 1))), /LiteSVM rejected/);
  assert.deepEqual(balances(), locked);
  x.freeze(x.operations, true);
  const quorum = [x.signers[0], x.signers[2]];
  assert.throws(() => x.send(settlement(quorum)), /LiteSVM rejected/);
  assert.deepEqual(balances(), locked);
  x.freeze(x.operations, false);
  x.svm.expireBlockhash();
  const tx = settlement(quorum);
  x.send(tx);
  const paid = [0n, 70n * unit, 20n * unit, 10n * unit];
  assert.deepEqual(balances(), paid);
  assert.throws(() => x.send(tx));
  assert.deepEqual(balances(), paid);
  assert.equal(next.balance(next.vault), unit);
});

test("rollover creates only a new empty escrow on the same ledger and authority", () => {
  const old = createLab(2);
  old.send(entry(old, 0));
  const next = createNextVault(old);
  assert.deepEqual(Object.keys(old), Object.keys(next));
  for (const key of Object.keys(old)) {
    if (key !== "vault") assert.ok(old[key] === next[key]);
  }
  assert.ok(!next.vault.equals(old.vault));
  const account = unpackAccount(next.vault, old.svm.getAccount(next.vault));
  assert.ok(account.owner.equals(old.authority));
  assert.ok(account.mint.equals(old.mint));
  assert.equal(old.balance(next.vault), 0n);
  assert.equal(next.balance(old.vault), unit);
  next.send(entry(next, 1));
  assert.equal(old.balance(next.vault), unit);
  assert.equal(old.balance(old.vault), unit);
});
