/// Mesh voice/video/screen-share for the den, signaled over the chain's own
/// statement store — the same trick the Polkadot app uses for its calls.
/// Media is P2P WebRTC (DTLS-SRTP encrypted); the chain only carries signed
/// offers/answers/ICE.
///
/// Mesh rules (friends-scale, ≤ ~8 in a room):
/// - presence: a channel-replacement statement per member (TTL 90s, refreshed)
/// - pairing: the lexicographically lower pubkey initiates; the higher pubkey
///   is the "polite" peer in perfect-negotiation terms
/// - signals carry a freshness seq (unix secs); anything older than 90s is
///   ignored so store replays don't resurrect dead calls

import {
	buildStatement,
	StatementClient,
	topicOf,
	toHex,
	type DecodedStatement,
	type StatementIdentity,
} from "./statements";

const FRESH_WINDOW_SECS = 90;
const STUN: RTCConfiguration = {
	iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }],
};

interface Signal {
	t: "offer" | "answer" | "ice" | "bye";
	from: string;
	to?: string;
	sdp?: string;
	candidate?: RTCIceCandidateInit | null;
	seq: number;
}

export interface PeerView {
	pubkey: string;
	streams: MediaStream[];
	state: RTCPeerConnectionState;
	speaking: boolean;
}

export interface CallState {
	joined: boolean;
	micOn: boolean;
	camOn: boolean;
	sharing: boolean;
	deafened: boolean;
	speaking: boolean;
	peers: PeerView[];
	local?: MediaStream;
	localScreen?: MediaStream;
}

interface Peer {
	pc: RTCPeerConnection;
	streams: Map<string, MediaStream>;
	makingOffer: boolean;
	polite: boolean;
	analyser?: AnalyserNode;
	speaking: boolean;
}

/// RMS-threshold speaking detector shared by local + remote streams.
class Meter {
	private ctx = new AudioContext();
	private buf = new Uint8Array(512);

	attach(stream: MediaStream): AnalyserNode | undefined {
		if (stream.getAudioTracks().length === 0) return undefined;
		const src = this.ctx.createMediaStreamSource(stream);
		const analyser = this.ctx.createAnalyser();
		analyser.fftSize = 512;
		src.connect(analyser);
		return analyser;
	}

	loud(analyser?: AnalyserNode): boolean {
		if (!analyser) return false;
		analyser.getByteTimeDomainData(this.buf as Uint8Array<ArrayBuffer>);
		let sum = 0;
		for (let i = 0; i < this.buf.length; i++) {
			const v = (this.buf[i] - 128) / 128;
			sum += v * v;
		}
		return Math.sqrt(sum / this.buf.length) > 0.04;
	}

	resume(): void {
		void this.ctx.resume().catch(() => {});
	}
}

export class CallRoom {
	private peers = new Map<string, Peer>();
	private local?: MediaStream;
	private screen?: MediaStream;
	private presenceTimer?: ReturnType<typeof setInterval>;
	private seen = new Set<string>();
	private joined = false;
	private micOn = true;
	private camOn = false;
	private deafened = false;
	private meter = new Meter();
	private localAnalyser?: AnalyserNode;
	private localSpeaking = false;
	private speakTimer?: ReturnType<typeof setInterval>;
	private listeners = new Set<(s: CallState) => void>();
	private me: string;

	constructor(
		private client: StatementClient,
		private id: StatementIdentity,
		private room: string,
	) {
		this.me = toHex(id.publicKey);
	}

	onChange(cb: (s: CallState) => void): () => void {
		this.listeners.add(cb);
		cb(this.state());
		return () => this.listeners.delete(cb);
	}

	private emit(): void {
		const s = this.state();
		this.listeners.forEach((cb) => cb(s));
	}

	state(): CallState {
		return {
			joined: this.joined,
			micOn: this.micOn,
			camOn: this.camOn,
			sharing: !!this.screen,
			deafened: this.deafened,
			speaking: this.localSpeaking,
			local: this.local,
			localScreen: this.screen,
			peers: [...this.peers.entries()].map(([pubkey, p]) => ({
				pubkey,
				streams: [...p.streams.values()],
				state: p.pc.connectionState,
				speaking: p.speaking,
			})),
		};
	}

	private get signalTopic(): Uint8Array {
		return topicOf(`den/${this.room}/signal`);
	}
	private get presenceTopic(): Uint8Array {
		return topicOf(`den/${this.room}/presence`);
	}

	async join(): Promise<void> {
		if (this.joined) return;
		this.local = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
		this.joined = true;
		this.meter.resume();
		this.localAnalyser = this.meter.attach(this.local);
		this.speakTimer = setInterval(() => this.pollSpeaking(), 250);

		await this.client.subscribe([this.presenceTopic], (stmts) => this.onPresence(stmts));
		await this.client.subscribe([this.signalTopic], (stmts) => this.onSignals(stmts));

		await this.publishPresence(true);
		this.presenceTimer = setInterval(() => void this.publishPresence(true), 45_000);
		this.emit();
	}

	private pollSpeaking(): void {
		let changed = false;
		const localNow = this.micOn && this.meter.loud(this.localAnalyser);
		if (localNow !== this.localSpeaking) {
			this.localSpeaking = localNow;
			changed = true;
		}
		for (const p of this.peers.values()) {
			const now = this.meter.loud(p.analyser);
			if (now !== p.speaking) {
				p.speaking = now;
				changed = true;
			}
		}
		if (changed) this.emit();
	}

	toggleDeafen(): void {
		this.deafened = !this.deafened;
		this.emit();
	}

	async leave(): Promise<void> {
		this.joined = false;
		clearInterval(this.presenceTimer);
		clearInterval(this.speakTimer);
		await this.sendSignal({ t: "bye", from: this.me, seq: nowSecs() }).catch(() => {});
		await this.publishPresence(false).catch(() => {});
		for (const p of this.peers.values()) p.pc.close();
		this.peers.clear();
		this.local?.getTracks().forEach((t) => t.stop());
		this.screen?.getTracks().forEach((t) => t.stop());
		this.local = undefined;
		this.screen = undefined;
		this.camOn = false;
		this.emit();
	}

	toggleMic(): void {
		this.micOn = !this.micOn;
		this.local?.getAudioTracks().forEach((t) => (t.enabled = this.micOn));
		this.emit();
	}

	async toggleCam(): Promise<void> {
		if (!this.local) return;
		if (this.camOn) {
			this.local.getVideoTracks().forEach((t) => {
				t.stop();
				this.local!.removeTrack(t);
				this.peers.forEach((p) =>
					p.pc.getSenders().filter((s) => s.track === t).forEach((s) => p.pc.removeTrack(s)),
				);
			});
			this.camOn = false;
		} else {
			const cam = await navigator.mediaDevices.getUserMedia({ video: true });
			const track = cam.getVideoTracks()[0];
			this.local.addTrack(track);
			this.peers.forEach((p) => p.pc.addTrack(track, this.local!));
			this.camOn = true;
		}
		this.emit();
	}

	async toggleShare(): Promise<void> {
		if (this.screen) {
			this.screen.getTracks().forEach((t) => {
				t.stop();
				this.peers.forEach((p) =>
					p.pc.getSenders().filter((s) => s.track === t).forEach((s) => p.pc.removeTrack(s)),
				);
			});
			this.screen = undefined;
		} else {
			this.screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
			this.screen.getVideoTracks()[0].onended = () => void this.toggleShare();
			for (const track of this.screen.getTracks())
				this.peers.forEach((p) => p.pc.addTrack(track, this.screen!));
		}
		this.emit();
	}

	// ── presence & roster ────────────────────────────────────────────────
	//
	// Channel-bearing statements are delivered live but NOT replayed to new
	// subscribers (store quirk, verified against the node) — so the roster
	// can't rely on replay. Instead, whenever an in-call member sees a NEW
	// peer announce itself, it re-announces its own presence after a short
	// jitter. A joiner therefore learns the whole roster within ~1s.

	private lastPresenceAt = 0;

	private async publishPresence(inCall: boolean): Promise<void> {
		this.lastPresenceAt = Date.now();
		const stmt = await buildStatement(this.id, {
			topics: [this.presenceTopic],
			channel: this.presenceTopic,
			data: new TextEncoder().encode(JSON.stringify({ inCall, seq: nowSecs() })),
			ttlSecs: FRESH_WINDOW_SECS,
			seq: nowSecs(),
		});
		await this.client.submit(stmt);
	}

	private onPresence(stmts: DecodedStatement[]): void {
		if (!this.joined) return;
		for (const s of stmts) {
			if (!s.signer || s.signer === this.me || !s.data) continue;
			let inCall = false;
			let seq = 0;
			try {
				const d = JSON.parse(new TextDecoder().decode(s.data));
				inCall = !!d.inCall;
				seq = Number(d.seq) || 0;
			} catch {
				continue;
			}
			if (nowSecs() - seq > FRESH_WINDOW_SECS) continue;
			if (inCall && !this.peers.has(s.signer)) {
				// Echo my presence so the newcomer learns the roster fast.
				if (Date.now() - this.lastPresenceAt > 2000) {
					setTimeout(
						() => void this.publishPresence(true).catch(() => {}),
						100 + Math.random() * 600,
					);
				}
				// Lower pubkey initiates the pair.
				if (this.me < s.signer) void this.connectTo(s.signer);
			}
			if (!inCall && this.peers.has(s.signer)) this.drop(s.signer);
		}
	}

	// ── pairing (perfect negotiation) ────────────────────────────────────

	private peerFor(remote: string): Peer {
		let peer = this.peers.get(remote);
		if (peer) return peer;
		const pc = new RTCPeerConnection(STUN);
		peer = {
			pc,
			streams: new Map(),
			makingOffer: false,
			polite: this.me > remote,
			speaking: false,
		};
		this.peers.set(remote, peer);

		this.local?.getTracks().forEach((t) => pc.addTrack(t, this.local!));
		this.screen?.getTracks().forEach((t) => pc.addTrack(t, this.screen!));

		pc.ontrack = (ev) => {
			for (const stream of ev.streams) {
				peer!.streams.set(stream.id, stream);
				if (!peer!.analyser) peer!.analyser = this.meter.attach(stream);
			}
			this.emit();
		};
		pc.onicecandidate = (ev) =>
			void this.sendSignal({
				t: "ice",
				from: this.me,
				to: remote,
				candidate: ev.candidate?.toJSON() ?? null,
				seq: nowSecs(),
			});
		pc.onnegotiationneeded = async () => {
			try {
				peer!.makingOffer = true;
				await pc.setLocalDescription();
				await this.sendSignal({
					t: "offer",
					from: this.me,
					to: remote,
					sdp: pc.localDescription!.sdp,
					seq: nowSecs(),
				});
			} finally {
				peer!.makingOffer = false;
			}
		};
		pc.onconnectionstatechange = () => {
			if (pc.connectionState === "failed" || pc.connectionState === "closed") this.drop(remote);
			else this.emit();
		};
		return peer;
	}

	private async connectTo(remote: string): Promise<void> {
		this.peerFor(remote); // onnegotiationneeded fires once tracks are added
	}

	private drop(remote: string): void {
		this.peers.get(remote)?.pc.close();
		this.peers.delete(remote);
		this.emit();
	}

	private async onSignals(stmts: DecodedStatement[]): Promise<void> {
		if (!this.joined) return;
		for (const s of stmts) {
			if (!s.signer || s.signer === this.me || !s.data) continue;
			const key = toHex(s.data).slice(0, 64) + s.signer;
			if (this.seen.has(key)) continue;
			this.seen.add(key);
			let sig: Signal;
			try {
				sig = JSON.parse(new TextDecoder().decode(s.data));
			} catch {
				continue;
			}
			if (nowSecs() - sig.seq > FRESH_WINDOW_SECS) continue;
			if (sig.t === "bye" && sig.from) {
				this.drop(sig.from);
				continue;
			}
			if (sig.to !== this.me) continue;

			const peer = this.peerFor(sig.from);
			const { pc } = peer;
			try {
				if (sig.t === "offer") {
					const collision = peer.makingOffer || pc.signalingState !== "stable";
					if (collision && !peer.polite) continue; // impolite peer ignores glare
					await pc.setRemoteDescription({ type: "offer", sdp: sig.sdp! });
					await pc.setLocalDescription();
					await this.sendSignal({
						t: "answer",
						from: this.me,
						to: sig.from,
						sdp: pc.localDescription!.sdp,
						seq: nowSecs(),
					});
				} else if (sig.t === "answer") {
					await pc.setRemoteDescription({ type: "answer", sdp: sig.sdp! });
				} else if (sig.t === "ice" && sig.candidate !== undefined) {
					await pc.addIceCandidate(sig.candidate ?? undefined).catch(() => {});
				}
			} catch (e) {
				console.warn("signal handling failed", sig.t, e);
			}
		}
	}

	private async sendSignal(sig: Signal): Promise<void> {
		const stmt = await buildStatement(this.id, {
			topics: [this.signalTopic],
			data: new TextEncoder().encode(JSON.stringify(sig)),
			ttlSecs: FRESH_WINDOW_SECS,
			seq: sig.seq,
		});
		await this.client.submit(stmt);
	}
}

const nowSecs = () => Math.floor(Date.now() / 1000);
