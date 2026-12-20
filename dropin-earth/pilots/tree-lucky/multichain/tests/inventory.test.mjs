import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { URL } from "node:url";
import inventory from "../asset-inventory.json" with { type: "json" };

const { assets, sources } = inventory;
const byNetwork = new Map(assets.map(row => [row.network, row]));
const bridged = "cross_chain_representation";
const source = path => readFileSync(new URL(path, import.meta.url), "utf8");

test("43 networks default to deny, including all listed and retired assets", () => {
  assert.equal(inventory.version, 1);
  assert.equal(inventory.defaultPolicy, "deny");
  assert.equal(inventory.enabled, false);
  assert.equal(assets.length, 43);
  assert.equal(byNetwork.size, assets.length);
  const counts = {};
  for (const row of assets) {
    assert.equal(row.enabled, false, row.network);
    assert.equal(row.asset, row.status === bridged ? "USDT0" : "USDT", row.network);
    counts[row.status] = (counts[row.status] ?? 0) + 1;
    if (row.status === "issuer_listed" || row.status === bridged) {
      assert.ok(row.identifierType && row.assetId, row.network);
      assert.ok(row.decimals === null || row.decimals === 6, row.network);
    } else {
      for (const key of ["identifierType", "assetId", "chainId", "decimals"]) {
        assert.equal(row[key], null, row.network + " " + key);
      }
    }
  }
  assert.deepEqual(counts, {
    issuer_listed: 13, cross_chain_representation: 24,
    deprecated_by_issuer: 5, issuer_usdt_unconfirmed: 1,
  });
  assert.equal(byNetwork.get("BNB Smart Chain").status, "issuer_usdt_unconfirmed");
});

test("all references resolve to the reviewed official sources for their asset class", () => {
  assert.deepEqual(sources, {
    tether: "https://tether.to/en/supported-protocols/",
    tenet: "https://docs.tenet.network/technical-documentation/deployments",
    tenetApi: "https://docs.tenet.network/api/deployments",
    tenetGuide: "https://docs.tenet.network/technical-documentation/developer/",
    tenetArchitecture: "https://docs.tenet.network/",
    monad: "https://docs.monad.xyz/developer-essentials/network-information/tokens-and-bridges",
    avax: "https://build.avax.network/docs/primary-network",
    kava: "https://docs.kava.io/docs/ethereum/metamask/",
    kaia: "https://docs.kaia.io/build/get-started/foundation-setup/",
    tron: "https://developers.tron.network/docs/token-scanner",
    ton: "https://docs.ton.org/contracts/standard/tokens/jettons/overview",
    solanaRpc: "https://api.mainnet.solana.com",
  });
  for (const row of assets) {
    assert.ok(Array.isArray(row.sources));
    assert.equal(new Set(row.sources).size, row.sources.length, row.network);
    for (const ref of row.sources) assert.ok(Object.hasOwn(sources, ref), row.network);
    assert.equal(row.sources.includes("tether"), row.status !== bridged, row.network);
    if (row.status === bridged) {
      for (const ref of ["tenet", "tenetApi", "tenetArchitecture"]) {
        assert.ok(row.sources.includes(ref), row.network);
      }
      if (row.decimals !== null) assert.ok(row.sources.includes("tenetGuide"), row.network);
    }
  }
  for (const [network, ref] of [["Monad","monad"], ["Solana","solanaRpc"], ["TON","ton"], ["TRON","tron"]]) {
    assert.ok(byNetwork.get(network).sources.includes(ref), network);
  }
});

test("network-specific identifiers stay distinct even where token addresses coincide", () => {
  const chains = new Set(), endpoints = new Set();
  for (const row of assets) {
    if (row.chainId !== null) {
      assert.ok(Number.isSafeInteger(row.chainId) && row.chainId > 0, row.network);
      assert.ok(!chains.has(row.chainId), row.network);
      chains.add(row.chainId);
      assert.match(row.assetId, /^0x[\da-f]{40}$/i, row.network);
    }
    if (row.lzEid != null) {
      assert.match(row.lzEid, /^\d{5}$/);
      assert.ok(!endpoints.has(row.lzEid), row.network);
      endpoints.add(row.lzEid);
    }
  }
  const monad = byNetwork.get("Monad");
  assert.equal(monad.lzEid, "30390");
  const sameToken = assets.filter(row => row.assetId?.toLowerCase() === monad.assetId.toLowerCase());
  assert.deepEqual(sameToken.map(row => row.chainId).sort((a, b) => a - b), [14, 143, 2818]);
  assert.equal(byNetwork.get("Tezos").tokenId, "0");
  assert.equal(byNetwork.get("Polkadot AssetHub").assetId, "1984");
  assert.notEqual(byNetwork.get("Aptos").contract, byNetwork.get("Aptos").assetId);
  assert.match(byNetwork.get("Stellar").classicAsset, /^USDT0:G[A-Z2-7]{55}$/);
  assert.equal(byNetwork.get("TRON").assetId, "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t");
});

test("snapshot pins every identifier to its network, status, denomination and precision", () => {
  // Regression guard only. Recheck the issuer and deployment records before refreshing.
  const rows = assets.map(a => [
    a.network, a.chainId, a.lzEid, a.asset, a.status, a.identifierType, a.assetId,
    a.tokenId, a.classicAsset, a.contract, a.genesis, a.decimals,
  ]).sort();
  assert.equal(createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    "0c841e0988f54a01fa5a954bc8bd99a3bce698edfb3a2714afc2d3d77789a13d");
});

test("EVM observation constants bind Ethereum USDT and Monad USDT0 separately", () => {
  const evm = source("../evm.mjs");
  const routes = [...evm.matchAll(/\[\s*(\d+)\s*,\s*\{\s*asset:\s*"([^"]+)",\s*issuerNative:\s*(true|false),\s*token:\s*"(0x[\da-f]+)"\s*\}\s*\]/g)];
  assert.deepEqual(routes.map(m => Number(m[1])).sort((a,b) => a-b), [1, 143]);
  for (const [, chain, asset, native, token] of routes) {
    const row = byNetwork.get(chain === "1" ? "Ethereum" : "Monad");
    assert.equal(row.chainId, Number(chain));
    assert.equal(row.asset, asset);
    assert.equal(row.status === "issuer_listed", native === "true");
    assert.equal(row.assetId.toLowerCase(), token);
  }
  assert.match(evm, /const amount\s*=\s*"1000000";/);
  assert.match(evm, /o\.decimals\s*===\s*6\b/);
  // The adapter requires observed evidence of precision even if issuer metadata omits it.
  assert.equal(byNetwork.get("Ethereum").decimals, null);
  assert.equal(byNetwork.get("Monad").decimals, 6);
});

test("TON and Solana public constants agree without loading either wallet stack", () => {
  const ton = source("../ton.mjs");
  const path = "../../vault-lab/mainnet-read.mjs";
  const sol = source(path);
  const jetton = byNetwork.get("TON"), spl = byNetwork.get("Solana");
  assert.equal(jetton.identifierType, "jetton_master");
  assert.equal(jetton.assetId, ton.match(/export const TON_USDT_MASTER\s*=\s*"([^"]+)"/)?.[1]);
  assert.equal(jetton.decimals, 6);
  assert.match(ton, /loadCoins\(\)\s*===\s*1_000_000n/);
  assert.equal(spl.identifierType, "spl_mint");
  assert.equal(spl.assetId, sol.match(/export const USDT_MINT\s*=\s*"([^"]+)"/)?.[1]);
  assert.equal(spl.genesis, sol.match(/export const MAINNET_GENESIS\s*=\s*"([^"]+)"/)?.[1]);
  assert.equal(spl.decimals, 6);
  assert.match(sol, /const unit\s*=\s*1000000n/);
  assert.match(sol, /uiTokenAmount\.decimals\s*===\s*6\b/);
});
