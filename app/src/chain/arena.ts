/// Queries and transactions against the arena runtime via PAPI's unsafe
/// (metadata-driven) API. Friend-group scale: full-map reads + light polling.

import { AccountId, Binary } from "polkadot-api";
import type { PolkadotSigner } from "polkadot-api/signer";
import { arenaApi } from "./client";

const ss58ToPubHex = (address: string): string => {
	const bytes = AccountId().enc(address);
	return "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

/// PAPI v2's unsafe API maps BoundedVec<u8> ↔ raw Uint8Array on decode and
/// accepts Uint8Array/Binary on encode; fixed-size [u8;N] params want plain
/// hex strings (verified empirically against the dev chain).
const utf8 = { enc: new TextEncoder(), dec: new TextDecoder() };
const toBytes = (s: string) => Binary.fromText(s);
const toHex = (u8: Uint8Array): string =>
	"0x" + Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");

export interface Member {
	address: string;
	/// Raw 32-byte public key as 0x-hex (== AccountId32 for sr25519).
	pubHex: string;
	nickname: string;
	joined: number;
}

export interface WallPost {
	id: bigint;
	author: string;
	text: string;
	at: number;
	reactions: number;
}

export type DareStateTag = "Open" | "Accepted" | "Proven" | "Disputed";

export interface DareView {
	id: bigint;
	creator: string;
	text: string;
	bounty: bigint;
	state: DareStateTag;
	daredevil?: string;
	proof?: string;
	deadline?: number;
	ayes?: number;
	nays?: number;
}

export type DuelPhase = "AwaitingAccept" | "Committing" | "Revealing";

export interface DuelView {
	id: bigint;
	challenger: string;
	opponent: string;
	stake: bigint;
	game: "RockPaperScissors" | "CoinFlip";
	phase: DuelPhase;
	commits: boolean[];
	reveals: boolean[];
	deadline: number;
}

export interface BoardRow {
	address: string;
	points: bigint;
}

export type GameKind = "Duel" | "DuelForfeit" | "Dare" | "Chicken" | "Bet";

export interface HistoryRecord {
	id: bigint;
	kind: GameKind;
	winner: string;
	loser?: string;
	amount: bigint;
	season: number;
	block: number;
}

export type MarketStateTag = "Open" | "Settled" | "Voided";

export interface MarketView {
	id: bigint;
	creator: string;
	title: string;
	outcomes: string[];
	pools: bigint[];
	closesAt: number;
	state: MarketStateTag;
	winner?: number;
	/// All standing bets: address → (outcome, stake). Cleared after settlement.
	bets: Map<string, { outcome: number; stake: bigint }>;
}

export interface ArenaSnapshot {
	members: Map<string, Member>;
	posts: WallPost[];
	pinned?: bigint;
	dares: DareView[];
	duels: DuelView[];
	markets: MarketView[];
	oracle?: string;
	board: BoardRow[];
	history: HistoryRecord[];
	season: number;
	crown?: { holder: string; season: number };
	motto?: string;
	blockNumber: number;
	myBalance: bigint;
	myInvitePending: boolean;
	myMembership?: Member;
}

const asText = (v: unknown): string => {
	if (v instanceof Uint8Array) return utf8.dec.decode(v);
	const b = v as { asText?: () => string } | null | undefined;
	if (b && typeof b.asText === "function") return b.asText();
	return typeof v === "string" ? v : String(v ?? "");
};

export async function fetchSnapshot(me: string): Promise<ArenaSnapshot> {
	const api = arenaApi();
	const [
		memberEntries,
		postEntries,
		pinned,
		dareEntries,
		duelEntries,
		marketEntries,
		oracleRaw,
		historyEntries,
		season,
		crownRaw,
		mottoRaw,
		header,
		account,
		invite,
	]: any[] = await Promise.all([
		api.query.Crew.Members.getEntries(),
		api.query.Wall.Posts.getEntries(),
		api.query.Wall.Pinned.getValue(),
		api.query.Dares.Dares.getEntries(),
		api.query.Duels.Duels.getEntries(),
		api.query.Book.Markets.getEntries(),
		api.query.Book.Oracle.getValue(),
		api.query.Seasons.History.getEntries(),
		api.query.Seasons.CurrentSeason.getValue(),
		api.query.Seasons.Crown.getValue(),
		api.query.Seasons.ChainMotto.getValue(),
		api.query.System.Number.getValue(),
		api.query.System.Account.getValue(me),
		api.query.Crew.Invites.getValue(me),
	]);

	const members = new Map<string, Member>(
		memberEntries.map(({ keyArgs, value }: any) => [
			keyArgs[0] as string,
			{
				address: keyArgs[0] as string,
				pubHex: ss58ToPubHex(keyArgs[0] as string),
				nickname: asText(value.nickname),
				joined: Number(value.joined),
			},
		]),
	);

	const posts: WallPost[] = postEntries
		.map(({ keyArgs, value }: any) => ({
			id: BigInt(keyArgs[0]),
			author: value.author as string,
			text: asText(value.text),
			at: Number(value.at),
			reactions: Number(value.reactions),
		}))
		.sort((a: WallPost, b: WallPost) => Number(b.id - a.id));

	const dares: DareView[] = dareEntries
		.map(({ keyArgs, value }: any) => {
			const state = value.state as { type: DareStateTag; value?: any };
			return {
				id: BigInt(keyArgs[0]),
				creator: value.creator as string,
				text: asText(value.text),
				bounty: BigInt(value.bounty),
				state: state.type,
				daredevil: state.value?.daredevil as string | undefined,
				proof: value.proof !== undefined ? asText(value.proof) : undefined,
				deadline: Number(state.value?.proof_due ?? state.value?.votes_until ?? 0) || undefined,
				ayes: state.value?.ayes !== undefined ? Number(state.value.ayes) : undefined,
				nays: state.value?.nays !== undefined ? Number(state.value.nays) : undefined,
			};
		})
		.sort((a: DareView, b: DareView) => Number(b.id - a.id));

	const duels: DuelView[] = duelEntries
		.map(({ keyArgs, value }: any) => ({
			id: BigInt(keyArgs[0]),
			challenger: value.challenger as string,
			opponent: value.opponent as string,
			stake: BigInt(value.stake),
			game: value.game.type as DuelView["game"],
			phase: value.phase.type as DuelPhase,
			commits: [value.commits[0] !== undefined, value.commits[1] !== undefined] as [
				boolean,
				boolean,
			],
			reveals: [value.reveals[0] !== undefined, value.reveals[1] !== undefined] as [
				boolean,
				boolean,
			],
			deadline: Number(value.deadline),
		}))
		.sort((a: DuelView, b: DuelView) => Number(b.id - a.id));

	const markets: MarketView[] = await Promise.all(
		marketEntries.map(async ({ keyArgs, value }: any) => {
			const id = BigInt(keyArgs[0]);
			const open = value.state.type === "Open";
			const betEntries: any[] = open ? await api.query.Book.Bets.getEntries(id) : [];
			return {
				id,
				creator: value.creator as string,
				title: asText(value.title),
				outcomes: value.outcomes.map(asText),
				pools: value.pools.map((p: any) => BigInt(p)),
				closesAt: Number(value.closes_at),
				state: value.state.type as MarketStateTag,
				winner: value.state.value?.winner !== undefined ? Number(value.state.value.winner) : undefined,
				bets: new Map(
					betEntries.map((e: any) => [
						e.keyArgs[1] as string,
						{ outcome: Number(e.value.outcome), stake: BigInt(e.value.stake) },
					]),
				),
			};
		}),
	);
	markets.sort((a, b) => Number(b.id - a.id));

	const history: HistoryRecord[] = historyEntries
		.map(({ keyArgs, value }: any) => {
			const [result, recSeason, block] = value;
			return {
				id: BigInt(keyArgs[0]),
				kind: result.kind.type as GameKind,
				winner: result.winner as string,
				loser: (result.loser as string | undefined) ?? undefined,
				amount: BigInt(result.amount),
				season: Number(recSeason),
				block: Number(block),
			};
		})
		.sort((a: HistoryRecord, b: HistoryRecord) => Number(b.id - a.id));

	const pointEntries = await api.query.Seasons.Points.getEntries(Number(season));
	const board: BoardRow[] = pointEntries
		.map(({ keyArgs, value }: any) => ({
			address: keyArgs[1] as string,
			points: BigInt(value),
		}))
		.sort((a: BoardRow, b: BoardRow) => Number(b.points - a.points));

	return {
		members,
		posts,
		pinned: pinned !== undefined ? BigInt(pinned) : undefined,
		dares,
		duels,
		markets,
		oracle: oracleRaw as string | undefined,
		board,
		history,
		season: Number(season),
		crown: crownRaw ? { holder: crownRaw[0] as string, season: Number(crownRaw[1]) } : undefined,
		motto: mottoRaw !== undefined ? asText(mottoRaw) : undefined,
		blockNumber: Number(header),
		myBalance: BigInt(account?.data?.free ?? 0),
		myInvitePending: invite !== undefined,
		myMembership: members.get(me),
	};
}

/// Sign, submit, settle — throws with a readable message on dispatch error.
async function submit(tx: any, signer: PolkadotSigner): Promise<void> {
	const result = await tx.signAndSubmit(signer);
	if (!result.ok) {
		const err = result.dispatchError;
		const detail =
			err?.type === "Module" && err.value?.type
				? `${err.value.type}.${err.value.value?.type ?? ""}`
				: JSON.stringify(err);
		throw new Error(detail);
	}
}

export const txs = {
	join: (signer: PolkadotSigner, nickname: string) =>
		submit(arenaApi().tx.Crew.join({ nickname: toBytes(nickname) }), signer),
	invite: (signer: PolkadotSigner, invitee: string) =>
		submit(arenaApi().tx.Crew.invite({ invitee }), signer),
	transfer: (signer: PolkadotSigner, dest: string, value: bigint) =>
		submit(
			arenaApi().tx.Balances.transfer_keep_alive({ dest: { type: "Id", value: dest }, value }),
			signer,
		),

	post: (signer: PolkadotSigner, text: string) =>
		submit(arenaApi().tx.Wall.post({ text: toBytes(text) }), signer),
	react: (signer: PolkadotSigner, id: bigint, emoji: number) =>
		submit(arenaApi().tx.Wall.react({ id, emoji }), signer),
	pin: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Wall.pin({ id }), signer),

	createDare: (signer: PolkadotSigner, text: string, bounty: bigint) =>
		submit(arenaApi().tx.Dares.create({ text: toBytes(text), bounty }), signer),
	acceptDare: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Dares.accept({ id }), signer),
	submitProof: (signer: PolkadotSigner, id: bigint, proof: string) =>
		submit(arenaApi().tx.Dares.submit_proof({ id, proof: toBytes(proof) }), signer),
	confirmDare: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Dares.confirm({ id }), signer),
	rejectDare: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Dares.reject({ id }), signer),
	voteDare: (signer: PolkadotSigner, id: bigint, aye: boolean) =>
		submit(arenaApi().tx.Dares.vote({ id, aye }), signer),
	resolveDare: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Dares.resolve({ id }), signer),
	cancelDare: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Dares.cancel({ id }), signer),
	reportChicken: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Dares.report_chicken({ id }), signer),

	challenge: (
		signer: PolkadotSigner,
		opponent: string,
		game: "RockPaperScissors" | "CoinFlip",
		stake: bigint,
	) =>
		submit(
			arenaApi().tx.Duels.challenge({ opponent, game: { type: game, value: undefined }, stake }),
			signer,
		),
	acceptDuel: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Duels.accept({ id }), signer),
	cancelDuel: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Duels.cancel({ id }), signer),
	commitDuel: (signer: PolkadotSigner, id: bigint, commitment: Uint8Array) =>
		submit(arenaApi().tx.Duels.commit({ id, commitment: toHex(commitment) }), signer),
	revealDuel: (signer: PolkadotSigner, id: bigint, mv: number, salt: Uint8Array) =>
		submit(arenaApi().tx.Duels.reveal({ id, mv, salt: toHex(salt) }), signer),
	claimTimeout: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Duels.claim_timeout({ id }), signer),

	setMotto: (signer: PolkadotSigner, motto: string) =>
		submit(arenaApi().tx.Seasons.set_motto({ motto: toBytes(motto) }), signer),

	createMarket: (
		signer: PolkadotSigner,
		title: string,
		outcomes: string[],
		closesAt: number,
	) =>
		submit(
			arenaApi().tx.Book.create_market({
				title: toBytes(title),
				outcomes: outcomes.map(toBytes),
				closes_at: closesAt,
			}),
			signer,
		),
	placeBet: (signer: PolkadotSigner, id: bigint, outcome: number, stake: bigint) =>
		submit(arenaApi().tx.Book.place_bet({ id, outcome, stake }), signer),
	settleMarket: (signer: PolkadotSigner, id: bigint, winner: number) =>
		submit(arenaApi().tx.Book.settle({ id, winner }), signer),
	voidMarket: (signer: PolkadotSigner, id: bigint) =>
		submit(arenaApi().tx.Book.void({ id }), signer),
};

/// Human line for a chronicle record — shared by the ledger and the den ticker.
export const describeRecord = (
	h: HistoryRecord,
	nickOf: (a: string) => string,
	fmt: (v: bigint) => string = fmtBraggot,
): { icon: string; text: string } => {
	const w = nickOf(h.winner);
	const l = h.loser ? nickOf(h.loser) : "";
	const amt = `${fmt(h.amount)} BRAG`;
	switch (h.kind) {
		case "Duel":
			return { icon: "⚔️", text: `${w} beat ${l} in a duel (+${amt})` };
		case "DuelForfeit":
			return { icon: "🐔", text: `${l} chickened out of a duel — ${w} collected ${amt}` };
		case "Dare":
			return { icon: "🎯", text: `${w} completed ${l}'s dare (+${amt})` };
		case "Chicken":
			return { icon: "🐔", text: `${l} blew a dare deadline (${amt} bounty survived)` };
		case "Bet":
			return { icon: "🎰", text: `${w} called it on the book (+${amt})` };
	}
};

export const fmtBraggot = (v: bigint): string => {
	const whole = v / 1_000_000_000_000n;
	const frac = (v % 1_000_000_000_000n) / 10_000_000_000n;
	return frac > 0n ? `${whole}.${frac.toString().padStart(2, "0")}` : `${whole}`;
};

export const parseBraggot = (s: string): bigint => {
	const [whole, frac = ""] = s.split(".");
	return (
		BigInt(whole || "0") * 1_000_000_000_000n +
		BigInt((frac + "000000000000").slice(0, 12))
	);
};
