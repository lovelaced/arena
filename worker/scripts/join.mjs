import { createClient, AccountId, Binary } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws-provider/node";
import { getPolkadotSigner } from "polkadot-api/signer";
import { sr25519CreateDerive } from "@polkadot-labs/hdkd";
import { DEV_PHRASE, entropyToMiniSecret, mnemonicToEntropy } from "@polkadot-labs/hdkd-helpers";

const derive = sr25519CreateDerive(entropyToMiniSecret(mnemonicToEntropy(DEV_PHRASE)));
const zorp = derive("//Zorp");
const zorpAddr = AccountId().dec(zorp.publicKey);
const client = createClient(getWsProvider("ws://127.0.0.1:9944"));
const api = client.getUnsafeApi();

// Zorp needs a few BRAGGOT for the join fee — Alice funds him (the app will
// say "ask a friend for gas" or the worker can drip; decide later).
const alice = derive("//Alice");
const aliceSigner = getPolkadotSigner(alice.publicKey, "Sr25519", alice.sign);
await api.tx.Balances.transfer_keep_alive({ dest: { type: "Id", value: zorpAddr }, value: 10_000_000_000_000n }).signAndSubmit(aliceSigner);

const zorpSigner = getPolkadotSigner(zorp.publicKey, "Sr25519", zorp.sign);
const res = await api.tx.Crew.join({ nickname: Binary.fromText("zorp") }).signAndSubmit(zorpSigner);
console.log("join ok:", res.ok);
const m = await api.query.Crew.Members.getValue(zorpAddr);
console.log("zorp member:", m !== undefined, "| nickname:", m?.nickname?.asText?.());
// statement allowance granted by crew pallet?
const raw = await client._request("state_getStorage", ["0x3a73746174656d656e745f616c6c6f77616e63653a" + Buffer.from(zorp.publicKey).toString("hex")]);
console.log("zorp statement allowance raw:", raw);
client.destroy();
process.exit(0);
