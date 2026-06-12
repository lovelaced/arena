/// CS2 oracle: auto-create and auto-settle book markets from real matches.
///
/// Runs on the Worker's cron trigger. Uses the PandaScore API (free tier:
/// https://app.pandascore.co — set PANDASCORE_TOKEN). Cloudflare KV keeps the
/// match↔market mapping:
///   cs2:match:<matchId>  → marketId       (tracked, not yet settled)
///   cs2:done:<matchId>   → "1"            (settled or skipped forever)
///
/// Market shape: title "TeamA vs TeamB — <league/serie>", outcomes [A, B],
/// betting closes at the scheduled match start.

import { createClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws-provider/web";
import { getPolkadotSigner } from "polkadot-api/signer";
import { sr25519CreateDerive } from "@polkadot-labs/hdkd";

const PANDASCORE = "https://api.pandascore.co";
const BLOCK_SECS = 6;
const HORIZON_HOURS = 48;

export interface Cs2Env {
	PANDASCORE_TOKEN?: string;
	INVITER_SEED: string;
	ARENA_RPC: string;
	CS2_KV: KVNamespace;
}

interface PsMatch {
	id: number;
	name: string;
	begin_at: string | null;
	winner_id: number | null;
	status: string;
	league?: { name?: string };
	serie?: { full_name?: string };
	opponents: Array<{ opponent: { id: number; name: string } }>;
}

function oracleSigner(miniSecretHex: string) {
	const hex = miniSecretHex.replace(/^0x/, "");
	const miniSecret = Uint8Array.from(hex.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
	const keypair = sr25519CreateDerive(miniSecret)("");
	return getPolkadotSigner(keypair.publicKey, "Sr25519", keypair.sign);
}

async function ps(env: Cs2Env, path: string): Promise<PsMatch[]> {
	const res = await fetch(`${PANDASCORE}${path}`, {
		headers: { Authorization: `Bearer ${env.PANDASCORE_TOKEN}` },
	});
	if (!res.ok) throw new Error(`pandascore ${path}: ${res.status}`);
	return (await res.json()) as PsMatch[];
}

export async function syncCs2(env: Cs2Env): Promise<string[]> {
	if (!env.PANDASCORE_TOKEN) return ["cs2: no PANDASCORE_TOKEN, skipping"];
	const log: string[] = [];
	const client = createClient(getWsProvider(env.ARENA_RPC));
	try {
		const api = client.getUnsafeApi();
		const signer = oracleSigner(env.INVITER_SEED);
		const nowBlock = Number(await api.query.System.Number.getValue());
		const nowMs = Date.now();

		// ── settle finished matches we track ──
		const tracked = await env.CS2_KV.list({ prefix: "cs2:match:" });
		for (const key of tracked.keys) {
			const matchId = key.name.slice("cs2:match:".length);
			const marketId = await env.CS2_KV.get(key.name);
			if (!marketId) continue;
			const [m] = await ps(env, `/csgo/matches?filter[id]=${matchId}`);
			if (!m || m.status === "canceled") {
				const r = await api.tx.Book.void({ id: BigInt(marketId) }).signAndSubmit(signer);
				log.push(`voided market ${marketId} (match ${matchId} canceled): ok=${r.ok}`);
				await env.CS2_KV.delete(key.name);
				await env.CS2_KV.put(`cs2:done:${matchId}`, "1");
				continue;
			}
			if (m.status !== "finished" || m.winner_id === null) continue;
			const winnerIdx = m.opponents.findIndex((o) => o.opponent.id === m.winner_id);
			if (winnerIdx < 0) continue;
			const r = await api.tx.Book.settle({ id: BigInt(marketId), winner: winnerIdx })
				.signAndSubmit(signer);
			log.push(`settled market ${marketId}: ${m.name} → ${m.opponents[winnerIdx].opponent.name}, ok=${r.ok}`);
			await env.CS2_KV.delete(key.name);
			await env.CS2_KV.put(`cs2:done:${matchId}`, "1");
		}

		// ── open markets for upcoming matches ──
		const upcoming = await ps(
			env,
			`/csgo/matches/upcoming?sort=begin_at&page[size]=20`,
		);
		for (const m of upcoming) {
			if (!m.begin_at || m.opponents.length !== 2) continue;
			const beginMs = Date.parse(m.begin_at);
			if (beginMs - nowMs > HORIZON_HOURS * 3600_000 || beginMs <= nowMs) continue;
			if (await env.CS2_KV.get(`cs2:match:${m.id}`)) continue;
			if (await env.CS2_KV.get(`cs2:done:${m.id}`)) continue;

			const [a, b] = m.opponents.map((o) => o.opponent.name);
			const event = m.serie?.full_name ?? m.league?.name ?? "CS2";
			const title = `${a} vs ${b} — ${event}`.slice(0, 128);
			const closesAt = nowBlock + Math.floor((beginMs - nowMs) / 1000 / BLOCK_SECS);

			const marketId = String(await api.query.Book.NextMarketId.getValue());
			const enc = new TextEncoder();
			const r = await api.tx.Book.create_market({
				title: enc.encode(title),
				outcomes: [enc.encode(a.slice(0, 32)), enc.encode(b.slice(0, 32))],
				closes_at: closesAt,
			}).signAndSubmit(signer);
			if (r.ok) {
				await env.CS2_KV.put(`cs2:match:${m.id}`, marketId);
				log.push(`opened market ${marketId}: ${title} (closes block ${closesAt})`);
			} else {
				log.push(`create failed for ${title}: ${JSON.stringify(r.dispatchError)}`);
			}
		}
	} finally {
		client.destroy();
	}
	return log;
}
