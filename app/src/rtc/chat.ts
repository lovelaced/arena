/// Text channels over the chain's statement store. Every message is an
/// sr25519-signed statement on a room topic with a 48h TTL — the store
/// replays recent history to new subscribers for free.
///
/// Payloads (JSON in the statement data):
///   {t:"msg",  body, at, reply?, mentions?: [pubhex]}
///   {t:"react", target: msgId, emoji, at}
///   {t:"typing", at}                     // short TTL, throttled

import { blake2b } from "@noble/hashes/blake2.js";
import {
	buildStatement,
	StatementClient,
	topicOf,
	toHex,
	type DecodedStatement,
	type StatementIdentity,
} from "./statements";

const CHAT_TTL_SECS = 48 * 3600;
const TYPING_TTL_SECS = 8;

export interface ChatMessage {
	id: string;
	from: string; // signer pubkey hex
	body: string;
	at: number; // unix secs (sender-claimed)
	reply?: string; // id of the replied-to message
	mentions: string[]; // pubhex list
	reactions: Map<string, Set<string>>; // emoji → reactor pubhex set
}

export interface ChatView {
	messages: ChatMessage[];
	typing: string[]; // pubhex currently typing (excluding self)
}

export const msgIdOf = (data: Uint8Array, signer: string): string =>
	toHex(blake2b(data, { dkLen: 16 })) + signer.slice(0, 10);

export class ChatRoom {
	private messages = new Map<string, ChatMessage>();
	/// reactions that arrived before their target message
	private orphanReactions = new Map<string, Array<{ emoji: string; from: string }>>();
	private typingAt = new Map<string, number>();
	private listeners = new Set<(v: ChatView) => void>();
	private subscribed = false;
	private lastTypingSent = 0;
	private me: string;

	constructor(
		private client: StatementClient,
		private id: StatementIdentity,
		public readonly room: string,
	) {
		this.me = toHex(id.publicKey);
	}

	private get topic(): Uint8Array {
		return topicOf(`den/${this.room}/chat`);
	}

	async open(): Promise<void> {
		if (this.subscribed) return;
		this.subscribed = true;
		await this.client.subscribe([this.topic], (stmts) => this.onStatements(stmts));
		setInterval(() => this.expireTyping(), 3000);
	}

	onChange(cb: (v: ChatView) => void): () => void {
		this.listeners.add(cb);
		cb(this.view());
		return () => this.listeners.delete(cb);
	}

	latestAt(): number {
		let max = 0;
		for (const m of this.messages.values()) if (m.at > max) max = m.at;
		return max;
	}

	private view(): ChatView {
		return {
			messages: [...this.messages.values()].sort((a, b) => a.at - b.at),
			typing: [...this.typingAt.keys()].filter((p) => p !== this.me),
		};
	}

	private notify(): void {
		const v = this.view();
		this.listeners.forEach((cb) => cb(v));
	}

	private expireTyping(): void {
		const cutoff = Date.now() / 1000 - TYPING_TTL_SECS;
		let changed = false;
		for (const [who, at] of this.typingAt)
			if (at < cutoff) {
				this.typingAt.delete(who);
				changed = true;
			}
		if (changed) this.notify();
	}

	private onStatements(stmts: DecodedStatement[]): void {
		let changed = false;
		for (const s of stmts) {
			if (!s.signer || !s.data) continue;
			let p: any;
			try {
				p = JSON.parse(new TextDecoder().decode(s.data));
			} catch {
				continue;
			}
			if (p.t === "msg" && typeof p.body === "string") {
				const id = msgIdOf(s.data, s.signer);
				if (this.messages.has(id)) continue;
				const msg: ChatMessage = {
					id,
					from: s.signer,
					body: String(p.body).slice(0, 4000),
					at: Number(p.at) || Number(s.expiry >> 32n) - CHAT_TTL_SECS,
					reply: typeof p.reply === "string" ? p.reply : undefined,
					mentions: Array.isArray(p.mentions) ? p.mentions.map(String) : [],
					reactions: new Map(),
				};
				for (const r of this.orphanReactions.get(id) ?? []) {
					if (!msg.reactions.has(r.emoji)) msg.reactions.set(r.emoji, new Set());
					msg.reactions.get(r.emoji)!.add(r.from);
				}
				this.orphanReactions.delete(id);
				this.messages.set(id, msg);
				changed = true;
			} else if (p.t === "react" && typeof p.target === "string" && typeof p.emoji === "string") {
				const target = this.messages.get(p.target);
				if (target) {
					if (!target.reactions.has(p.emoji)) target.reactions.set(p.emoji, new Set());
					target.reactions.get(p.emoji)!.add(s.signer);
				} else {
					const list = this.orphanReactions.get(p.target) ?? [];
					list.push({ emoji: p.emoji, from: s.signer });
					this.orphanReactions.set(p.target, list);
				}
				changed = true;
			} else if (p.t === "typing") {
				if (Number(p.at) > Date.now() / 1000 - TYPING_TTL_SECS) {
					this.typingAt.set(s.signer, Number(p.at));
					changed = true;
				}
			}
		}
		if (changed) this.notify();
	}

	private async post(payload: object, ttl: number): Promise<void> {
		const at = Math.floor(Date.now() / 1000);
		const stmt = await buildStatement(this.id, {
			topics: [this.topic],
			data: new TextEncoder().encode(JSON.stringify(payload)),
			ttlSecs: ttl,
			seq: at,
		});
		await this.client.submit(stmt);
	}

	async send(body: string, reply?: string, mentions: string[] = []): Promise<void> {
		await this.post(
			{ t: "msg", body, at: Math.floor(Date.now() / 1000), reply, mentions },
			CHAT_TTL_SECS,
		);
	}

	async react(target: string, emoji: string): Promise<void> {
		await this.post({ t: "react", target, emoji, at: Math.floor(Date.now() / 1000) }, CHAT_TTL_SECS);
	}

	/// Throttled; call freely from input onChange.
	typing(): void {
		const now = Date.now();
		if (now - this.lastTypingSent < 4000) return;
		this.lastTypingSent = now;
		void this.post({ t: "typing", at: Math.floor(now / 1000) }, TYPING_TTL_SECS).catch(() => {});
	}
}
