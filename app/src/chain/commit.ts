/// Duel commitments, mirroring the runtime exactly:
///   blake2_256( SCALE(duel_id: u64, who: AccountId32, move: u8, salt: [u8;32]) )
/// = blake2b-256( u64-LE ++ pubkey(32) ++ move(1) ++ salt(32) )
/// Salts persist in localStorage so reveals survive a refresh.

import { blake2b } from "@noble/hashes/blake2.js";

const SALT_KEY = (duelId: bigint) => `arena/duel-salt/${duelId}`;

export function makeCommitment(
	duelId: bigint,
	publicKey: Uint8Array,
	mv: number,
): { commitment: Uint8Array; salt: Uint8Array } {
	const salt = crypto.getRandomValues(new Uint8Array(32));
	const data = new Uint8Array(8 + 32 + 1 + 32);
	new DataView(data.buffer).setBigUint64(0, duelId, true);
	data.set(publicKey, 8);
	data[40] = mv;
	data.set(salt, 41);
	const commitment = blake2b(data, { dkLen: 32 });
	localStorage.setItem(
		SALT_KEY(duelId),
		JSON.stringify({ mv, salt: Array.from(salt) }),
	);
	return { commitment, salt };
}

export function recallCommitment(duelId: bigint): { mv: number; salt: Uint8Array } | null {
	const raw = localStorage.getItem(SALT_KEY(duelId));
	if (!raw) return null;
	const parsed = JSON.parse(raw) as { mv: number; salt: number[] };
	return { mv: parsed.mv, salt: Uint8Array.from(parsed.salt) };
}

export function forgetCommitment(duelId: bigint): void {
	localStorage.removeItem(SALT_KEY(duelId));
}
