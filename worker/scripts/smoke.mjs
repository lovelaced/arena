// Live smoke of the gatekeeper's chain path against a local dev node:
// Ferdie (founding crew) plays the inviter bot; "//Zorp" is the fresh invitee.
//   node scripts/smoke.mjs [ws://127.0.0.1:9944]
import { createClient, AccountId } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws-provider/node";
import { getPolkadotSigner } from "polkadot-api/signer";
import { sr25519CreateDerive } from "@polkadot-labs/hdkd";
import { DEV_PHRASE, entropyToMiniSecret, mnemonicToEntropy } from "@polkadot-labs/hdkd-helpers";

const rpc = process.argv[2] ?? "ws://127.0.0.1:9944";
const derive = sr25519CreateDerive(entropyToMiniSecret(mnemonicToEntropy(DEV_PHRASE)));
const ferdie = derive("//Ferdie");
const zorp = derive("//Zorp");
const ss58 = AccountId().dec;
const ferdieAddr = ss58(ferdie.publicKey);
const zorpAddr = ss58(zorp.publicKey);

const client = createClient(getWsProvider(rpc));
const api = client.getUnsafeApi();

const ferdieMember = await api.query.Crew.Members.getValue(ferdieAddr);
console.log("ferdie is member:", ferdieMember !== undefined, "| nickname:", ferdieMember?.nickname?.asText?.());

const signer = getPolkadotSigner(ferdie.publicKey, "Sr25519", ferdie.sign);
const res = await api.tx.Crew.invite({ invitee: zorpAddr }).signAndSubmit(signer);
console.log("invite ok:", res.ok, "| tx:", res.txHash);

const invite = await api.query.Crew.Invites.getValue(zorpAddr);
console.log("zorp invited by:", invite, "(expect ferdie:", ferdieAddr + ")");
client.destroy();
process.exit(0);
