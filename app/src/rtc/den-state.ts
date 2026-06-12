/// Cross-cutting den state: who's online, which channels exist, who's in
/// which voice room, and what you haven't read yet.
///
/// - Online presence: channel-replacement statement on `den/presence`,
///   heartbeat every 50s (TTL 120s). Channel statements don't replay, so on
///   seeing a NEW face every client re-announces after a jitter — the roster
///   converges in about a second.
/// - Channel registry: plain statements on `den/channels` (30-day TTL, these
///   DO replay): {t:"chan", name, at}.
/// - Voice occupancy: the per-room call presence topics, observed read-only.

import {
	buildStatement,
	StatementClient,
	topicOf,
	toHex,
	type DecodedStatement,
	type StatementIdentity,
} from "./statements";

const ONLINE_TTL = 120;
const HEARTBEAT_MS = 50_000;

export interface DenInfo {
	online: Set<string>; // pubhex
	channels: string[]; // user-created text channels
	voice: Map<string, Set<string>>; // room → pubhex in call
}

const UNREAD_KEY = "arena/last-read/v1";

export class DenState {
	private online = new Map<string, number>(); // pubhex → last seen secs
	private channels = new Set<string>(["general", "clips", "the-book"]);
	private voice = new Map<string, Map<string, number>>(); // room → pub → seq
	private listeners = new Set<(i: DenInfo) => void>();
	private lastAnnounce = 0;
	private watchedVoice = new Set<string>();
	private me: string;
	private lastRead: Record<string, number>;

	constructor(
		private client: StatementClient,
		private id: StatementIdentity,
	) {
		this.me = toHex(id.publicKey);
		this.lastRead = JSON.parse(localStorage.getItem(UNREAD_KEY) ?? "{}");
	}

	async start(): Promise<void> {
		await this.client.subscribe([topicOf("den/presence")], (s) => this.onPresence(s));
		await this.client.subscribe([topicOf("den/channels")], (s) => this.onChannels(s));
		await this.announce();
		setInterval(() => void this.announce().catch(() => {}), HEARTBEAT_MS);
		setInterval(() => this.sweep(), 15_000);
	}

	onChange(cb: (i: DenInfo) => void): () => void {
		this.listeners.add(cb);
		cb(this.info());
		return () => this.listeners.delete(cb);
	}

	info(): DenInfo {
		const now = Date.now() / 1000;
		return {
			online: new Set(
				[...this.online.entries()].filter(([, at]) => now - at < ONLINE_TTL).map(([p]) => p),
			),
			channels: [...this.channels],
			voice: new Map(
				[...this.voice.entries()].map(([room, m]) => [
					room,
					new Set([...m.entries()].filter(([, at]) => now - at < 90).map(([p]) => p)),
				]),
			),
		};
	}

	private notify(): void {
		const i = this.info();
		this.listeners.forEach((cb) => cb(i));
	}

	private sweep(): void {
		this.notify(); // recompute freshness windows
	}

	// ── online presence ──────────────────────────────────────────────────

	private async announce(): Promise<void> {
		this.lastAnnounce = Date.now();
		this.online.set(this.me, Date.now() / 1000);
		const t = topicOf("den/presence");
		const stmt = await buildStatement(this.id, {
			topics: [t],
			channel: t,
			data: new TextEncoder().encode(JSON.stringify({ t: "online", at: nowSecs() })),
			ttlSecs: ONLINE_TTL,
			seq: nowSecs(),
		});
		await this.client.submit(stmt);
	}

	private onPresence(stmts: DecodedStatement[]): void {
		for (const s of stmts) {
			if (!s.signer || !s.data) continue;
			try {
				const p = JSON.parse(new TextDecoder().decode(s.data));
				if (nowSecs() - Number(p.at) > ONLINE_TTL) continue;
				const isNew = !this.online.has(s.signer);
				this.online.set(s.signer, Number(p.at));
				if (isNew && s.signer !== this.me && Date.now() - this.lastAnnounce > 3000) {
					setTimeout(() => void this.announce().catch(() => {}), 150 + Math.random() * 800);
				}
			} catch {
				/* ignore */
			}
		}
		this.notify();
	}

	// ── channel registry ─────────────────────────────────────────────────

	private onChannels(stmts: DecodedStatement[]): void {
		for (const s of stmts) {
			if (!s.data) continue;
			try {
				const p = JSON.parse(new TextDecoder().decode(s.data));
				if (p.t === "chan" && typeof p.name === "string") {
					const name = p.name.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24);
					if (name) this.channels.add(name);
				}
			} catch {
				/* ignore */
			}
		}
		this.notify();
	}

	async createChannel(name: string): Promise<void> {
		const stmt = await buildStatement(this.id, {
			topics: [topicOf("den/channels")],
			data: new TextEncoder().encode(JSON.stringify({ t: "chan", name, at: nowSecs() })),
			ttlSecs: 30 * 24 * 3600,
			seq: nowSecs(),
		});
		await this.client.submit(stmt);
	}

	// ── voice occupancy (observe rooms without joining) ──────────────────

	async watchVoice(room: string): Promise<void> {
		if (this.watchedVoice.has(room)) return;
		this.watchedVoice.add(room);
		this.voice.set(room, new Map());
		await this.client.subscribe([topicOf(`den/${room}/presence`)], (stmts) => {
			const m = this.voice.get(room)!;
			for (const s of stmts) {
				if (!s.signer || !s.data) continue;
				try {
					const p = JSON.parse(new TextDecoder().decode(s.data));
					if (p.inCall && nowSecs() - Number(p.seq) < 90) m.set(s.signer, Number(p.seq));
					else m.delete(s.signer);
				} catch {
					/* ignore */
				}
			}
			this.notify();
		});
	}

	// ── unread tracking (local) ──────────────────────────────────────────

	markRead(room: string, latestAt: number): void {
		if ((this.lastRead[room] ?? 0) >= latestAt) return;
		this.lastRead[room] = latestAt;
		localStorage.setItem(UNREAD_KEY, JSON.stringify(this.lastRead));
	}

	isUnread(room: string, latestAt: number): boolean {
		return latestAt > (this.lastRead[room] ?? 0);
	}
}

/// DM room name for a pair — order-independent.
export const dmRoom = (a: string, b: string): string => {
	const [lo, hi] = [a, b].sort();
	return `dm/${lo.slice(2, 18)}/${hi.slice(2, 18)}`;
};

const nowSecs = () => Math.floor(Date.now() / 1000);
