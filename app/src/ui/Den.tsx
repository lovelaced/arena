import { useEffect, useMemo, useRef, useState } from "react";
import type { Ctx } from "../App";
import { fmtBraggot, parseBraggot, txs, type MarketView } from "../chain/arena";
import { ARENA_RPC } from "../chain/client";
import { CallRoom, type CallState } from "../rtc/call";
import { ChatRoom, type ChatMessage } from "../rtc/chat";
import { StatementClient } from "../rtc/statements";

let client: StatementClient | undefined;
const stmtClient = () => (client ??= new StatementClient(ARENA_RPC));
const chatRooms = new Map<string, ChatRoom>();
let activeCall: CallRoom | undefined;

const FIXED_CHANNELS = ["general", "the-book"];

export function Den({ ctx }: { ctx: Ctx }) {
	const { id, snap, nickOf } = ctx;
	const [channel, setChannel] = useState("general");
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [call, setCall] = useState<CallState | null>(null);
	const [draft, setDraft] = useState("");
	const [err, setErr] = useState<string | null>(null);
	const feedRef = useRef<HTMLDivElement>(null);

	const identity = useMemo(() => ({ publicKey: id.publicKey, sign: id.rawSign }), [id]);

	const watchChannels = snap.markets
		.filter((m) => m.state === "Open")
		.map((m) => ({ key: `market-${m.id}`, market: m }));
	const activeMarket = watchChannels.find((w) => w.key === channel)?.market;

	// chat per channel
	useEffect(() => {
		let room = chatRooms.get(channel);
		if (!room) {
			room = new ChatRoom(stmtClient(), identity, channel);
			chatRooms.set(channel, room);
			room.open().catch((e) => setErr(`chat: ${String(e).slice(0, 120)}`));
		}
		setMessages([]);
		return room.onChange(setMessages);
	}, [channel, identity]);

	// call state mirrors the single active call room
	useEffect(() => activeCall?.onChange(setCall), []);

	useEffect(() => {
		feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight });
	}, [messages]);

	const joinVoice = async () => {
		try {
			if (activeCall) await activeCall.leave();
			activeCall = new CallRoom(stmtClient(), identity, channel);
			activeCall.onChange(setCall);
			await activeCall.join();
		} catch (e) {
			setErr(`call: ${String(e).slice(0, 140)}`);
		}
	};
	const leaveVoice = async () => {
		await activeCall?.leave();
		activeCall = undefined;
		setCall(null);
	};

	const send = () => {
		const body = draft.trim();
		if (!body) return;
		setDraft("");
		chatRooms
			.get(channel)
			?.send(body)
			.catch((e) => setErr(`send: ${String(e).slice(0, 120)}`));
	};

	const nickOfPub = (pubHex: string) => {
		for (const m of snap.members.values()) if (m.pubHex === pubHex) return m.nickname;
		return pubHex.slice(2, 8);
	};

	return (
		<section className="den">
			<aside className="den-rail">
				<div className="den-rail-title">channels</div>
				{FIXED_CHANNELS.map((c) => (
					<button
						key={c}
						className={`den-chan ${channel === c ? "active" : ""}`}
						onClick={() => setChannel(c)}
					>
						# {c}
					</button>
				))}
				{watchChannels.length > 0 && <div className="den-rail-title">watch parties</div>}
				{watchChannels.map(({ key, market }) => (
					<button
						key={key}
						className={`den-chan watch ${channel === key ? "active" : ""}`}
						onClick={() => setChannel(key)}
					>
						▶ {market.title.slice(0, 28)}
					</button>
				))}

				<div className="den-voice-controls">
					{!call?.joined ? (
						<button className="act" onClick={() => void joinVoice()}>
							🎙 join voice
						</button>
					) : (
						<>
							<button className="act ghost" onClick={() => activeCall?.toggleMic()}>
								{call.micOn ? "🎙 mute" : "🔇 unmute"}
							</button>
							<button className="act ghost" onClick={() => void activeCall?.toggleCam()}>
								{call.camOn ? "📷 cam off" : "📷 cam on"}
							</button>
							<button className="act ghost" onClick={() => void activeCall?.toggleShare()}>
								{call.sharing ? "🖥 stop share" : "🖥 share screen"}
							</button>
							<button className="act danger" onClick={() => void leaveVoice()}>
								leave
							</button>
						</>
					)}
				</div>
			</aside>

			<div className="den-main">
				{err && (
					<div className="notice error">
						{err} <button className="act ghost" onClick={() => setErr(null)}>dismiss</button>
					</div>
				)}

				{call?.joined && (
					<div className="call-grid">
						<Tile stream={call.local} label="you" muted self />
						{call.localScreen && <Tile stream={call.localScreen} label="your screen" muted self />}
						{call.peers.flatMap((p) =>
							p.streams.length > 0
								? p.streams.map((s, i) => (
										<Tile key={p.pubkey + s.id} stream={s} label={`${nickOfPub(p.pubkey)}${i > 0 ? " ·screen" : ""}`} />
									))
								: [<Tile key={p.pubkey} label={`${nickOfPub(p.pubkey)} (${p.state})`} />],
						)}
					</div>
				)}

				{activeMarket && <MarketInline ctx={ctx} m={activeMarket} />}

				<div className="chat-feed" ref={feedRef}>
					{messages.length === 0 && (
						<div className="empty">nothing yet. statements are signed — own your words.</div>
					)}
					{messages.map((m) => (
						<div key={m.id} className={`chat-msg ${m.from === pubHexOf(ctx) ? "mine" : ""}`}>
							<span className="chat-who">{nickOfPub(m.from)}</span>
							<span className="chat-body">{m.body}</span>
							<span className="chat-at">{new Date(m.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
						</div>
					))}
				</div>

				<div className="row chat-composer">
					<input
						value={draft}
						placeholder={`message #${activeMarket ? "watch party" : channel} — signed, gossiped, 48h`}
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => e.key === "Enter" && send()}
					/>
					<button className="act narrow" onClick={send} disabled={!draft.trim()}>
						send
					</button>
				</div>
			</div>
		</section>
	);
}

const pubHexOf = (ctx: Ctx) =>
	"0x" + Array.from(ctx.id.publicKey, (b) => b.toString(16).padStart(2, "0")).join("");

function Tile({
	stream,
	label,
	muted,
	self,
}: {
	stream?: MediaStream;
	label: string;
	muted?: boolean;
	self?: boolean;
}) {
	const ref = useRef<HTMLVideoElement>(null);
	const hasVideo = !!stream && stream.getVideoTracks().length > 0;
	useEffect(() => {
		if (ref.current && stream) ref.current.srcObject = stream;
	}, [stream]);
	return (
		<div className={`tile ${self ? "self" : ""}`}>
			{stream ? (
				<video ref={ref} autoPlay playsInline muted={muted} className={hasVideo ? "" : "audio-only"} />
			) : null}
			{!hasVideo && <div className="tile-avatar">🎙</div>}
			<span className="tile-label">{label}</span>
		</div>
	);
}

/// Compact market panel for watch parties: bet without leaving the call.
function MarketInline({ ctx, m }: { ctx: Ctx; m: MarketView }) {
	const { id, snap, run, busy, nickOf } = ctx;
	const [stake, setStake] = useState("5");
	const total = m.pools.reduce((a, p) => a + p, 0n);
	const open = snap.blockNumber < m.closesAt;
	const myBet = m.bets.get(id.address);

	return (
		<div className="market-inline">
			<div className="byline">
				<span className="who">{nickOf(m.creator)}</span>
				<span className="stamp gold">{fmtBraggot(total)} pot</span>
				{open ? <span className="stamp green">LIVE</span> : <span className="stamp dim">AWAITING CALL</span>}
				{myBet && (
					<span className="stamp gold">
						you: {m.outcomes[myBet.outcome]} ({fmtBraggot(myBet.stake)})
					</span>
				)}
			</div>
			<div className="market-inline-title">{m.title}</div>
			<div className="market-inline-row">
				<input
					className="narrow"
					value={stake}
					onChange={(e) => setStake(e.target.value)}
					title="stake in BRAGGOT"
				/>
				{m.outcomes.map((label, i) => {
					const pool = m.pools[i] ?? 0n;
					const x = pool === 0n || total === 0n ? "—" : `×${(Number((total * 100n) / pool) / 100).toFixed(2)}`;
					const disabled = !open || !!busy || (myBet && myBet.outcome !== i);
					return (
						<button
							key={i}
							className="act ghost"
							disabled={disabled}
							onClick={() =>
								void run("bet", () => txs.placeBet(id.signer, m.id, i, parseBraggot(stake)))
							}
						>
							{label} <b>{x}</b>
						</button>
					);
				})}
			</div>
		</div>
	);
}
