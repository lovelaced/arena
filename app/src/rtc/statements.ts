/// Minimal statement-store client speaking the node's JSON-RPC directly.
///
/// Wire format implemented 1:1 from sp-statement-store (substrate/primitives/
/// statement-store/src/lib.rs): a statement encodes as SCALE `Vec<Field>` —
/// compact(field count), then tagged fields in order:
///   0 proof (enum: 0 = Sr25519 { sig[64], signer[32] })
///   1 decryption key   2 expiry u64 LE (always)   3 channel [u8;32]
///   4..7 topics [u8;32]   8 data (compact len ++ bytes)
/// The signing payload (`signature_material`) is the same encoding with NO
/// length prefix and NO proof field.
///
/// RPC surface (sc-rpc-api/src/statement/mod.rs):
///   statement_submit(["0x<scale>"])
///   statement_subscribeStatement([filter]) → notifications on "statement_statement"
///   filter JSON: "any" | {"matchAll": ["0x<topic>"]} | {"matchAny": [...]}
///   event JSON: {"event":"newStatements","data":{"statements":["0x..."]}}

import { blake2b } from "@noble/hashes/blake2.js";

export type SignFn = (msg: Uint8Array) => Uint8Array | Promise<Uint8Array>;

export interface StatementIdentity {
	publicKey: Uint8Array;
	sign: SignFn;
}

export interface DecodedStatement {
	signer?: string; // hex pubkey of sr25519 proof, if present
	expiry: bigint;
	channel?: string; // hex
	topics: string[]; // hex
	data?: Uint8Array;
}

export const toHex = (u8: Uint8Array): string =>
	"0x" + Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");

export const fromHex = (hex: string): Uint8Array =>
	Uint8Array.from(
		(hex.replace(/^0x/, "").match(/.{2}/g) ?? []).map((b) => parseInt(b, 16)),
	);

/// 32-byte topic/channel from a human name.
export const topicOf = (name: string): Uint8Array =>
	blake2b(new TextEncoder().encode(`arena/${name}`), { dkLen: 32 });

function compactU32(n: number): Uint8Array {
	if (n < 1 << 6) return Uint8Array.of(n << 2);
	if (n < 1 << 14) {
		const v = (n << 2) | 0b01;
		return Uint8Array.of(v & 0xff, (v >> 8) & 0xff);
	}
	const v = (n << 2) | 0b10;
	return Uint8Array.of(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
}

function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

function u64le(v: bigint): Uint8Array {
	const out = new Uint8Array(8);
	new DataView(out.buffer).setBigUint64(0, v, true);
	return out;
}

export interface StatementFields {
	topics?: Uint8Array[]; // up to 4
	channel?: Uint8Array;
	data: Uint8Array;
	/// Seconds from now until expiry.
	ttlSecs: number;
	/// Low 32 bits of the expiry field; higher wins channel replacement races.
	seq?: number;
}

function encodeFields(f: StatementFields): { body: Uint8Array; count: number } {
	const parts: Uint8Array[] = [];
	let count = 0;
	const expirySecs = BigInt(Math.floor(Date.now() / 1000) + f.ttlSecs);
	const seq = BigInt((f.seq ?? 0) >>> 0);
	parts.push(Uint8Array.of(2), u64le((expirySecs << 32n) | seq));
	count++;
	if (f.channel) {
		parts.push(Uint8Array.of(3), f.channel);
		count++;
	}
	(f.topics ?? []).slice(0, 4).forEach((t, i) => {
		parts.push(Uint8Array.of(4 + i), t);
		count++;
	});
	parts.push(Uint8Array.of(8), compactU32(f.data.length), f.data);
	count++;
	return { body: concat(...parts), count };
}

/// Build and sign a full statement, ready for `statement_submit`.
export async function buildStatement(
	id: StatementIdentity,
	f: StatementFields,
): Promise<Uint8Array> {
	const { body, count } = encodeFields(f);
	// signature_material = fields without length prefix or proof
	const signature = await id.sign(body);
	const proof = concat(
		Uint8Array.of(0), // Field::AuthenticityProof tag
		Uint8Array.of(0), // Proof::Sr25519 variant
		signature,
		id.publicKey,
	);
	return concat(compactU32(count + 1), proof, body);
}

/// Decode the fields we care about. Tolerant: unknown layouts return null.
export function decodeStatement(bytes: Uint8Array): DecodedStatement | null {
	try {
		let o = 0;
		const compact = (): number => {
			const b = bytes[o];
			if ((b & 0b11) === 0) {
				o += 1;
				return b >> 2;
			}
			if ((b & 0b11) === 0b01) {
				const v = bytes[o] | (bytes[o + 1] << 8);
				o += 2;
				return v >> 2;
			}
			const v = bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24);
			o += 4;
			return v >>> 2;
		};
		const take = (n: number): Uint8Array => {
			const s = bytes.slice(o, o + n);
			o += n;
			return s;
		};
		const out: DecodedStatement = { expiry: 0n, topics: [] };
		const fields = compact();
		for (let i = 0; i < fields; i++) {
			const tag = bytes[o++];
			switch (tag) {
				case 0: {
					const variant = bytes[o++];
					if (variant === 0 || variant === 1) {
						const sig = take(64);
						void sig;
						out.signer = toHex(take(32));
					} else {
						take(65);
						take(33);
					}
					break;
				}
				case 1:
					take(32);
					break;
				case 2:
					out.expiry = new DataView(bytes.buffer, bytes.byteOffset + o, 8).getBigUint64(0, true);
					o += 8;
					break;
				case 3:
					out.channel = toHex(take(32));
					break;
				case 4:
				case 5:
				case 6:
				case 7:
					out.topics.push(toHex(take(32)));
					break;
				case 8:
					out.data = take(compact());
					break;
				default:
					return null;
			}
		}
		return out;
	} catch {
		return null;
	}
}

type Json = Record<string, unknown>;

/// Tiny JSON-RPC-over-WebSocket client with pubsub + auto-reconnect.
export class StatementClient {
	private ws?: WebSocket;
	private nextId = 1;
	private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
	private subs = new Map<string, (statements: Uint8Array[]) => void>();
	private resubscribe: Array<{ filter: unknown; cb: (s: Uint8Array[]) => void }> = [];
	private closed = false;
	/// Memoized in-flight connection so concurrent start() callers all wait
	/// for the same socket instead of racing a CONNECTING WebSocket.
	private connecting?: Promise<void>;

	constructor(private url: string) {}

	private connect(): Promise<void> {
		return new Promise((resolve, reject) => {
			const ws = new WebSocket(this.url);
			this.ws = ws;
			ws.onopen = () => {
				// re-establish subscriptions after a reconnect
				const todo = [...this.resubscribe];
				this.resubscribe = [];
				for (const { filter, cb } of todo) void this.subscribeRaw(filter, cb);
				resolve();
			};
			ws.onerror = () => reject(new Error("statement store ws error"));
			ws.onclose = () => {
				this.connecting = undefined;
				if (!this.closed)
					setTimeout(() => {
						this.connecting ??= this.connect();
						this.connecting.catch(() => (this.connecting = undefined));
					}, 2000);
			};
			ws.onmessage = (ev) => this.onMessage(JSON.parse(ev.data as string) as Json);
		});
	}

	private onMessage(msg: Json): void {
		if (typeof msg.id === "number" && this.pending.has(msg.id)) {
			const p = this.pending.get(msg.id)!;
			this.pending.delete(msg.id);
			if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
			else p.resolve(msg.result);
			return;
		}
		if (msg.method === "statement_statement") {
			const params = msg.params as { subscription: string; result: Json };
			const cb = this.subs.get(params.subscription);
			const result = params.result;
			if (cb && result?.event === "newStatements") {
				const data = result.data as { statements: string[] };
				cb(data.statements.map(fromHex));
			}
		}
	}

	private request(method: string, params: unknown[]): Promise<unknown> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.ws!.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
		});
	}

	async start(): Promise<void> {
		if (this.ws?.readyState === WebSocket.OPEN) return;
		this.connecting ??= this.connect();
		try {
			await this.connecting;
		} catch (e) {
			this.connecting = undefined;
			throw e;
		}
	}

	async submit(statement: Uint8Array): Promise<unknown> {
		await this.start();
		return this.request("statement_submit", [toHex(statement)]);
	}

	private async subscribeRaw(filter: unknown, cb: (s: Uint8Array[]) => void): Promise<string> {
		const subId = (await this.request("statement_subscribeStatement", [filter])) as string;
		this.subs.set(subId, cb);
		this.resubscribe.push({ filter, cb });
		return subId;
	}

	/// Subscribe to statements carrying ALL of the given topics.
	async subscribe(topics: Uint8Array[], cb: (s: DecodedStatement[]) => void): Promise<void> {
		await this.start();
		await this.subscribeRaw({ matchAll: topics.map(toHex) }, (raw) => {
			const decoded = raw
				.map(decodeStatement)
				.filter((d): d is DecodedStatement => d !== null);
			if (decoded.length) cb(decoded);
		});
	}

	destroy(): void {
		this.closed = true;
		this.ws?.close();
	}
}
