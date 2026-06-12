/// Text channels over the chain's statement store. Every message is an
/// sr25519-signed statement on a room topic with a 48h TTL — the store
/// replays recent history to new subscribers for free.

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

export interface ChatMessage {
	id: string;
	from: string; // signer pubkey hex
	body: string;
	at: number; // unix secs (sender-claimed)
}

export class ChatRoom {
	private messages = new Map<string, ChatMessage>();
	private listeners = new Set<(msgs: ChatMessage[]) => void>();
	private subscribed = false;

	constructor(
		private client: StatementClient,
		private id: StatementIdentity,
		private room: string,
	) {}

	private get topic(): Uint8Array {
		return topicOf(`den/${this.room}/chat`);
	}

	async open(): Promise<void> {
		if (this.subscribed) return;
		this.subscribed = true;
		await this.client.subscribe([this.topic], (stmts) => this.onStatements(stmts));
	}

	onChange(cb: (msgs: ChatMessage[]) => void): () => void {
		this.listeners.add(cb);
		cb(this.sorted());
		return () => this.listeners.delete(cb);
	}

	private sorted(): ChatMessage[] {
		return [...this.messages.values()].sort((a, b) => a.at - b.at);
	}

	private onStatements(stmts: DecodedStatement[]): void {
		let changed = false;
		for (const s of stmts) {
			if (!s.signer || !s.data) continue;
			let parsed: { t?: string; body?: string; at?: number };
			try {
				parsed = JSON.parse(new TextDecoder().decode(s.data));
			} catch {
				continue;
			}
			if (parsed.t !== "msg" || typeof parsed.body !== "string") continue;
			const id = toHex(blake2b(s.data, { dkLen: 16 })) + s.signer.slice(0, 10);
			if (this.messages.has(id)) continue;
			this.messages.set(id, {
				id,
				from: s.signer,
				body: parsed.body.slice(0, 2000),
				at: Number(parsed.at) || Number(s.expiry >> 32n) - CHAT_TTL_SECS,
			});
			changed = true;
		}
		if (changed) {
			const msgs = this.sorted();
			this.listeners.forEach((cb) => cb(msgs));
		}
	}

	async send(body: string): Promise<void> {
		const at = Math.floor(Date.now() / 1000);
		const stmt = await buildStatement(this.id, {
			topics: [this.topic],
			data: new TextEncoder().encode(JSON.stringify({ t: "msg", body, at })),
			ttlSecs: CHAT_TTL_SECS,
			seq: at,
		});
		await this.client.submit(stmt);
	}
}
