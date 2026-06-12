/// On-chain side of the gatekeeper: sign and submit `crew.invite(invitee)`
/// on the arena chain with the inviter-bot account.
///
/// Uses PAPI's unsafe (descriptor-less) API so the worker doesn't need
/// generated chain descriptors — the call shape is looked up from on-chain
/// metadata at runtime.

import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws-provider/web";
import { getPolkadotSigner } from "polkadot-api/signer";
import { sr25519CreateDerive } from "@polkadot-labs/hdkd";

/// 50 BRAGGOT (12 decimals): covers the join fee plus a few games.
const GAS_DRIP = 50_000_000_000_000n;

export interface InviteResult {
	ok: boolean;
	status: "invited" | "already-member" | "already-invited" | "failed";
	detail?: string;
	txHash?: string;
}

function inviterSigner(miniSecretHex: string) {
	const hex = miniSecretHex.replace(/^0x/, "");
	if (hex.length !== 64) throw new Error("INVITER_SEED must be a 0x-prefixed 32-byte hex mini-secret");
	const miniSecret = Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
	// Root keypair (no derivation path) from the mini-secret.
	const keypair = sr25519CreateDerive(miniSecret)("");
	return getPolkadotSigner(keypair.publicKey, "Sr25519", keypair.sign);
}

export async function inviteOnChain(
	rpcUrl: string,
	inviterSeed: string,
	inviteeSs58: string,
): Promise<InviteResult> {
	const client = createClient(getWsProvider(rpcUrl));
	try {
		const api = client.getUnsafeApi();
		const signer = inviterSigner(inviterSeed);

		// Idempotency: already a member or already invited → success, no tx.
		const member = await api.query.Crew.Members.getValue(inviteeSs58);
		if (member !== undefined) return { ok: true, status: "already-member" };
		const invite = await api.query.Crew.Invites.getValue(inviteeSs58);
		if (invite !== undefined) return { ok: true, status: "already-invited" };

		const tx = api.tx.Crew.invite({ invitee: inviteeSs58 });
		const result = await tx.signAndSubmit(signer);
		if (result.ok) {
			// Fresh accounts hold zero BRAGGOT — drip enough to join and play
			// a little. Failure here is non-fatal (a friend can always top up).
			await api.tx.Balances.transfer_keep_alive({
				dest: { type: "Id", value: inviteeSs58 },
				value: GAS_DRIP,
			})
				.signAndSubmit(signer)
				.catch(() => {});
			return { ok: true, status: "invited", txHash: result.txHash };
		}
		return {
			ok: false,
			status: "failed",
			detail: JSON.stringify(result.dispatchError),
			txHash: result.txHash,
		};
	} finally {
		client.destroy();
	}
}
