import { createClient, Binary } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";
import { getPolkadotSigner } from "polkadot-api/signer";
import { sr25519CreateDerive } from "@polkadot-labs/hdkd";
import { DEV_PHRASE, entropyToMiniSecret, mnemonicToEntropy, ss58Address } from "@polkadot-labs/hdkd-helpers";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { writeFileSync } from "node:fs";

const devDerive = sr25519CreateDerive(entropyToMiniSecret(mnemonicToEntropy(DEV_PHRASE)));
const K = Object.fromEntries(["Alice","Bob","Charlie","Dave","Eve","Ferdie"].map(n => [n, devDerive(`//${n}`)]));
const sig = (k) => getPolkadotSigner(k.publicKey, "Sr25519", k.sign);
const addr = (k) => ss58Address(k.publicKey, 42);
const U = 1_000_000_000_000n;

const mnemonic = generateMnemonic(wordlist, 128);
const erin = sr25519CreateDerive(entropyToMiniSecret(mnemonicToEntropy(mnemonic)))("");
writeFileSync("/tmp/erin-mnemonic.txt", mnemonic);
console.log("erin:", addr(erin));

const client = createClient(getWsProvider("ws://127.0.0.1:9944"));
const api = client.getUnsafeApi();
const tx = async (label, t, signer) => {
  const r = await t.signAndSubmit(signer);
  console.log(label, r.ok ? "ok" : JSON.stringify(r.dispatchError));
};

const member = await api.query.Crew.Members.getValue(addr(erin));
if (member === undefined) {
  await tx("invite erin", api.tx.Crew.invite({ invitee: addr(erin) }), sig(K.Ferdie));
  await tx("fund erin", api.tx.Balances.transfer_keep_alive({ dest: { type: "Id", value: addr(erin) }, value: 500n * U }), sig(K.Alice));
  await tx("erin joins", api.tx.Crew.join({ nickname: Binary.fromText("erin") }), sig(erin));
}

await tx("wall alice", api.tx.Wall.post({ text: Binary.fromText("dave still owes me 40 BRAGGOT from the kebab incident. the chain remembers, david.") }), sig(K.Alice));
await tx("wall bob", api.tx.Wall.post({ text: Binary.fromText("officially retired from coinflips. 0-3 tonight. the coin is rigged and I can prove it (I cannot)") }), sig(K.Bob));
await tx("wall charlie", api.tx.Wall.post({ text: Binary.fromText("won the dare, ate the pepper, regret is temporary, BRAGGOT is forever 🌶️") }), sig(K.Charlie));
const posts = await api.query.Wall.Posts.getEntries();
const newest = posts.map(p => BigInt(p.keyArgs[0])).sort((a,b)=>Number(b-a))[0];
await tx("react d", api.tx.Wall.react({ id: newest, emoji: 0 }), sig(K.Dave));
await tx("react e", api.tx.Wall.react({ id: newest, emoji: 3 }), sig(K.Eve));
await tx("react a", api.tx.Wall.react({ id: newest - 1n, emoji: 2 }), sig(K.Alice));

await tx("dare bob", api.tx.Dares.create({ text: Binary.fromText("do your next standup meeting in a pirate voice. full commitment. proof or it didn't happen."), bounty: 25n * U }), sig(K.Bob));
const dareId = BigInt(await api.query.Dares.NextDareId.getValue()) - 1n;
await tx("charlie accepts", api.tx.Dares.accept({ id: dareId }), sig(K.Charlie));
await tx("dare eve", api.tx.Dares.create({ text: Binary.fromText("beat dave in mario kart with the wheel held upside down"), bounty: 10n * U }), sig(K.Eve));

await tx("duel alice→erin", api.tx.Duels.challenge({ opponent: addr(erin), game: { type: "RockPaperScissors", value: undefined }, stake: 5n * U }), sig(K.Alice));
await tx("duel dave→eve", api.tx.Duels.challenge({ opponent: addr(K.Eve), game: { type: "CoinFlip", value: undefined }, stake: 8n * U }), sig(K.Dave));
const duelId = BigInt(await api.query.Duels.NextDuelId.getValue()) - 1n;
await tx("eve accepts", api.tx.Duels.accept({ id: duelId }), sig(K.Eve));

const now = Number(await api.query.System.Number.getValue());
await tx("market", api.tx.Book.create_market({
  title: Binary.fromText("NAVI vs FaZe — IEM Katowice grand final"),
  outcomes: [Binary.fromText("NAVI"), Binary.fromText("FaZe")],
  closes_at: now + 4000,
}), sig(K.Ferdie));
const mId = BigInt(await api.query.Book.NextMarketId.getValue()) - 1n;
await tx("bet alice", api.tx.Book.place_bet({ id: mId, outcome: 0, stake: 30n * U }), sig(K.Alice));
await tx("bet bob", api.tx.Book.place_bet({ id: mId, outcome: 1, stake: 25n * U }), sig(K.Bob));
await tx("bet charlie", api.tx.Book.place_bet({ id: mId, outcome: 0, stake: 15n * U }), sig(K.Charlie));
await tx("bet erin", api.tx.Book.place_bet({ id: mId, outcome: 1, stake: 10n * U }), sig(erin));

await tx("end season", api.tx.Sudo.sudo({ call: api.tx.Seasons.force_end_season({}).decodedCall }), sig(K.Alice));
await tx("motto", api.tx.Seasons.set_motto({ motto: Binary.fromText("regret is temporary. BRAGGOT is forever.") }), sig(K.Charlie));
await tx("pin", api.tx.Wall.pin({ id: newest }), sig(K.Charlie));

console.log("seeded.");
client.destroy(); process.exit(0);
