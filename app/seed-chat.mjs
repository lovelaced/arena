// Seed den chat + presence statements. Run right before capturing.
import { StatementClient, buildStatement, topicOf, toHex } from "./src/rtc/statements.ts";
import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { sr25519CreateDerive } from "@polkadot-labs/hdkd";
import { DEV_PHRASE, entropyToMiniSecret, mnemonicToEntropy } from "@polkadot-labs/hdkd-helpers";
import { blake2b } from "@noble/hashes/blake2.js";

const devDerive = sr25519CreateDerive(entropyToMiniSecret(mnemonicToEntropy(DEV_PHRASE)));
const K = Object.fromEntries(["Alice","Bob","Charlie","Eve"].map(n => [n, devDerive(`//${n}`)]));
const idOf = (k) => ({ publicKey: k.publicKey, sign: k.sign });
const msgId = (data, signer) => toHex(blake2b(data, { dkLen: 16 })) + signer.slice(0, 10);

const chain = createClient(getWsProvider("ws://127.0.0.1:9944"));
const mId = BigInt(await chain.getUnsafeApi().query.Book.NextMarketId.getValue()) - 1n;
chain.destroy();

const sc = new StatementClient("ws://127.0.0.1:9944");
const now = () => Math.floor(Date.now() / 1000);

async function say(k, room, body, opts = {}) {
  const data = new TextEncoder().encode(JSON.stringify({ t: "msg", body, at: opts.at ?? now(), reply: opts.reply, mentions: opts.mentions ?? [] }));
  await sc.submit(await buildStatement(idOf(k), { topics: [topicOf(`den/${room}/chat`)], data, ttlSecs: 48*3600, seq: opts.at ?? now() }));
  return msgId(data, toHex(k.publicKey));
}
async function react(k, room, target, emoji) {
  const data = new TextEncoder().encode(JSON.stringify({ t: "react", target, emoji, at: now() }));
  await sc.submit(await buildStatement(idOf(k), { topics: [topicOf(`den/${room}/chat`)], data, ttlSecs: 48*3600, seq: now() }));
}
async function online(k) {
  const t = topicOf("den/presence");
  const data = new TextEncoder().encode(JSON.stringify({ t: "online", at: now() }));
  await sc.submit(await buildStatement(idOf(k), { topics: [t], channel: t, data, ttlSecs: 120, seq: now() }));
}

const base = now() - 1500;
await say(K.Alice, "general", "ok who's around for the IEM final tonight", { at: base });
const bobMsg = await say(K.Bob, "general", "in. already 25 deep on FaZe. fading alice is a lifestyle", { at: base + 240 });
const charlieMsg = await say(K.Charlie, "general", "the ledger says that lifestyle is 2-7 this season", { at: base + 310, reply: bobMsg });
await say(K.Eve, "general", "I'm only here to collect when dave forfeits the coinflip again", { at: base + 600 });
await say(K.Alice, "general", "watch party channel is up, get in there", { at: base + 900 });
await react(K.Alice, "general", charlieMsg, "🔥");
await react(K.Eve, "general", charlieMsg, "💀");
await react(K.Charlie, "general", bobMsg, "🤡");

await say(K.Alice, `market-${mId}`, "NAVI looking terrifying on inferno today", { at: base + 1000 });
await say(K.Bob, `market-${mId}`, "cope. the ×2 on FaZe is free money", { at: base + 1100 });
await say(K.Charlie, `market-${mId}`, "pot's at 80. somebody's rent is in there", { at: base + 1200 });

await online(K.Alice); await online(K.Bob); await online(K.Charlie);
console.log("chat + presence seeded, market channel: market-" + mId);
sc.destroy(); process.exit(0);
