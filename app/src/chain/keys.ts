/// In-browser identity: a bip39 mnemonic generated on first visit, kept in
/// localStorage, derived to an sr25519 root keypair. The backend never sees it;
/// back it up from the Vault panel. (Host-mode product accounts could replace
/// this later, but crew membership is bound to this key, so it stays the signer
/// in both modes for now.)

import { sr25519CreateDerive } from "@polkadot-labs/hdkd";
import {
	entropyToMiniSecret,
	mnemonicToEntropy,
	ss58Address,
} from "@polkadot-labs/hdkd-helpers";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { getPolkadotSigner, type PolkadotSigner } from "polkadot-api/signer";

const STORE_KEY = "arena/mnemonic/v1";

export interface ArenaIdentity {
	address: string;
	publicKey: Uint8Array;
	signer: PolkadotSigner;
	/// Raw sr25519 signature over arbitrary bytes — used for statement-store
	/// proofs, which must NOT have PAPI's `<Bytes>` envelope.
	rawSign: (msg: Uint8Array) => Uint8Array | Promise<Uint8Array>;
	mnemonic: string;
}

export function loadOrCreateIdentity(): ArenaIdentity {
	let mnemonic = localStorage.getItem(STORE_KEY);
	if (!mnemonic) {
		mnemonic = generateMnemonic(wordlist, 128);
		localStorage.setItem(STORE_KEY, mnemonic);
	}
	return identityFromMnemonic(mnemonic);
}

export function importIdentity(mnemonic: string): ArenaIdentity {
	const id = identityFromMnemonic(mnemonic.trim());
	localStorage.setItem(STORE_KEY, mnemonic.trim());
	return id;
}

function identityFromMnemonic(mnemonic: string): ArenaIdentity {
	const miniSecret = entropyToMiniSecret(mnemonicToEntropy(mnemonic));
	const keypair = sr25519CreateDerive(miniSecret)("");
	return {
		address: ss58Address(keypair.publicKey, 42),
		publicKey: keypair.publicKey,
		signer: getPolkadotSigner(keypair.publicKey, "Sr25519", keypair.sign),
		rawSign: keypair.sign,
		mnemonic,
	};
}
