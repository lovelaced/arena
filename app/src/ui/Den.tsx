import { useEffect, useMemo, useRef, useState } from "react";
import type { Ctx } from "../App";
import {
	describeRecord,
	fmtBraggot,
	parseBraggot,
	txs,
	type MarketView,
	type Member,
} from "../chain/arena";
import { ARENA_RPC } from "../chain/client";
import { CallRoom, type CallState } from "../rtc/call";
import { Board } from "./Board";
import { Book } from "./Book";
import { Dares } from "./Dares";
import { Duels } from "./Duels";
import { Join } from "./Join";
import { Wall } from "./Wall";
import { ChatRoom, type ChatMessage, type ChatView } from "../rtc/chat";
import { DenState, dmRoom, type DenInfo } from "../rtc/den-state";
import { StatementClient } from "../rtc/statements";

let client: StatementClient | undefined;
const stmtClient = () => (client ??= new StatementClient(ARENA_RPC));
const chatRooms = new Map<string, ChatRoom>();
let denState: DenState | undefined;
let activeCall: CallRoom | undefined;
let activeCallRoom = "";

const QUICK_EMOJI = ["🔥", "💀", "🤡", "👑", "🐔", "🫡"];

const GAME_CHANNELS: Array<{ key: string; icon: string; label: string }> = [
	{ key: "wall", icon: "🪦", label: "the-wall" },
	{ key: "dares", icon: "🎯", label: "dares" },
	{ key: "duels", icon: "⚔️", label: "duels" },
	{ key: "book", icon: "🎰", label: "the-book" },
	{ key: "ledger", icon: "👑", label: "ledger" },
];
const isGameChannel = (c: string) => GAME_CHANNELS.some((g) => g.key === c) || c === "vault";

export function Den({ ctx }: { ctx: Ctx }) {
	const { id, snap } = ctx;
	const [channel, setChannel] = useState("general");
	const [chat, setChat] = useState<ChatView>({ messages: [], typing: [] });
	const [den, setDen] = useState<DenInfo | null>(null);
	const [call, setCall] = useState<CallState | null>(null);
	const [draft, setDraft] = useState("");
	const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
	const [newChan, setNewChan] = useState("");
	const [err, setErr] = useState<string | null>(null);
	const [, bump] = useState(0); // unread refresh
	const feedRef = useRef<HTMLDivElement>(null);

	const identity = useMemo(() => ({ publicKey: id.publicKey, sign: id.rawSign }), [id]);
	const myPub = useMemo(
		() => "0x" + Array.from(id.publicKey, (b) => b.toString(16).padStart(2, "0")).join(""),
		[id],
	);
	const members = [...snap.members.values()];
	const byPub = useMemo(() => new Map(members.map((m) => [m.pubHex, m])), [snap.members]);
	const nickOfPub = (pub: string) => byPub.get(pub)?.nickname ?? pub.slice(2, 8);

	// boot the den state machine once
	useEffect(() => {
		if (!denState) {
			denState = new DenState(stmtClient(), identity);
			denState.start().catch((e) => setErr(`den: ${String(e).slice(0, 120)}`));
		}
		return denState.onChange(setDen);
	}, [identity]);

	const watchChannels = snap.markets
		.filter((m) => m.state === "Open")
		.map((m) => ({ key: `market-${m.id}`, market: m }));
	const activeMarket = watchChannels.find((w) => w.key === channel)?.market;
	const textChannels = den?.channels ?? ["general"];
	const dmPartners = members.filter((m) => m.pubHex !== myPub);

	const roomOf = (chan: string) =>
		chan.startsWith("dm:") ? dmRoom(myPub, chan.slice(3)) : chan;

	const openRoom = (chan: string) => {
		const room = roomOf(chan);
		let cr = chatRooms.get(room);
		if (!cr) {
			cr = new ChatRoom(stmtClient(), identity, room);
			chatRooms.set(room, cr);
			cr.open().catch((e) => setErr(`chat: ${String(e).slice(0, 120)}`));
			cr.onChange(() => bump((n) => n + 1)); // keep unread badges fresh
		}
		return cr;
	};

	// open + subscribe the active channel, watch voice occupancy for the rail
	useEffect(() => {
		const cr = openRoom(channel);
		setChat({ messages: [], typing: [] });
		setReplyTo(null);
		const off = cr.onChange((v) => {
			setChat(v);
			denState?.markRead(cr.room, cr.latestAt());
		});
		for (const c of [...textChannels, ...watchChannels.map((w) => w.key)])
			void denState?.watchVoice(c).catch(() => {});
		return off;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [channel, textChannels.join(","), watchChannels.map((w) => w.key).join(",")]);

	useEffect(() => {
		feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight });
	}, [chat.messages.length]);

	// unread counts in the tab title
	useEffect(() => {
		const unread = [...chatRooms.values()].filter((r) =>
			denState?.isUnread(r.room, r.latestAt()),
		).length;
		document.title = unread > 0 ? `(${unread}) arena` : "arena";
	});

	const send = () => {
		const body = draft.trim();
		if (!body) return;
		const mentions = members
			.filter((m) => body.includes(`@${m.nickname}`))
			.map((m) => m.pubHex);
		setDraft("");
		const r = replyTo?.id;
		setReplyTo(null);
		openRoom(channel)
			.send(body, r, mentions)
			.catch((e) => setErr(`send: ${String(e).slice(0, 120)}`));
	};

	const joinVoice = async () => {
		try {
			if (activeCall) await activeCall.leave();
			activeCall = new CallRoom(stmtClient(), identity, roomOf(channel));
			activeCallRoom = channel;
			activeCall.onChange(setCall);
			await activeCall.join();
		} catch (e) {
			setErr(`call: ${String(e).slice(0, 140)}`);
		}
	};
	const leaveVoice = async () => {
		await activeCall?.leave();
		activeCall = undefined;
		activeCallRoom = "";
		setCall(null);
	};

	const msgById = new Map(chat.messages.map((m) => [m.id, m]));

	// #general gets the chain's pulse: chronicle records interleaved into the
	// feed at their estimated wall-clock time (6s target block time).
	type FeedItem =
		| { kind: "msg"; at: number; m: (typeof chat.messages)[number] }
		| { kind: "sys"; at: number; icon: string; text: string; key: string };
	const nowSec = Math.floor(Date.now() / 1000);
	const feed: FeedItem[] = chat.messages.map((m) => ({ kind: "msg", at: m.at, m }));
	if (channel === "general") {
		for (const h of snap.history) {
			const at = nowSec - (snap.blockNumber - h.block) * 6;
			const d = describeRecord(h, ctx.nickOf);
			feed.push({ kind: "sys", at, icon: d.icon, text: d.text, key: `h${h.id}` });
		}
	}
	feed.sort((a, b) => a.at - b.at);

	return (
		<section className="den den--app">
			<aside className="den-rail">
				<div className="rail-brand">
					<div className="rail-brand-name">arena</div>
					{snap.motto && <div className="rail-brand-motto">{snap.motto}</div>}
					<div className="rail-brand-meta">
						season {snap.season + 1} · block {snap.blockNumber}
					</div>
				</div>

				<div className="den-rail-title">games</div>
				{GAME_CHANNELS.map((g) => (
					<button
						key={g.key}
						className={`den-chan ${channel === g.key ? "active" : ""}`}
						onClick={() => setChannel(g.key)}
					>
						<span className="den-chan-icon">{g.icon}</span> {g.label}
					</button>
				))}

				<div className="den-rail-title">text channels</div>
				{textChannels.map((c) => (
					<RailItem key={c} chan={c} icon="#" />
				))}
				<form
					className="den-newchan"
					onSubmit={(e) => {
						e.preventDefault();
						if (newChan.trim()) {
							void denState?.createChannel(newChan.trim());
							setNewChan("");
						}
					}}
				>
					<input
						value={newChan}
						placeholder="+ new channel"
						onChange={(e) => setNewChan(e.target.value)}
					/>
				</form>

				{watchChannels.length > 0 && <div className="den-rail-title">watch parties</div>}
				{watchChannels.map(({ key, market }) => (
					<RailItem key={key} chan={key} icon="▶" label={market.title.slice(0, 26)} />
				))}

				<div className="den-rail-title">direct</div>
				{dmPartners.map((m) => (
					<RailItem
						key={m.pubHex}
						chan={`dm:${m.pubHex}`}
						icon="@"
						label={m.nickname}
						online={den?.online.has(m.pubHex)}
					/>
				))}

				<div className="den-voice-controls">
					{!call?.joined ? (
						<button className="act" onClick={() => void joinVoice()}>
							🎙 join voice — {channelLabel(channel)}
						</button>
					) : (
						<>
							<div className="voice-status">
								in voice: <b>{channelLabel(activeCallRoom)}</b>
							</div>
							<div className="voice-btns">
								<button
									className={`act ghost ${call.micOn ? "" : "off"}`}
									title={call.micOn ? "mute" : "unmute"}
									onClick={() => activeCall?.toggleMic()}
								>
									{call.micOn ? "🎙" : "🔇"}
								</button>
								<button
									className={`act ghost ${call.deafened ? "off" : ""}`}
									title="deafen"
									onClick={() => activeCall?.toggleDeafen()}
								>
									{call.deafened ? "🙉" : "🎧"}
								</button>
								<button
									className={`act ghost ${call.camOn ? "on" : ""}`}
									title="camera"
									onClick={() => void activeCall?.toggleCam()}
								>
									📷
								</button>
								<button
									className={`act ghost ${call.sharing ? "on" : ""}`}
									title="share screen"
									onClick={() => void activeCall?.toggleShare()}
								>
									🖥
								</button>
								<button className="act danger" title="leave" onClick={() => void leaveVoice()}>
									⏻
								</button>
							</div>
						</>
					)}
				</div>

				<div className="user-bar">
					<span className="dot on" />
					<div className="user-bar-id">
						<div className="user-bar-nick">{snap.myMembership?.nickname ?? "you"}</div>
						<div className="user-bar-bal">{fmtBraggot(snap.myBalance)} BRAG</div>
					</div>
					<button
						className="user-bar-gear"
						title="vault & settings"
						onClick={() => setChannel("vault")}
					>
						⚙
					</button>
				</div>
			</aside>

			<div className="den-main">
				{err && (
					<div className="notice error">
						{err}{" "}
						<button className="act ghost" onClick={() => setErr(null)}>
							dismiss
						</button>
					</div>
				)}

				{watchChannels.length > 0 && (
					<div className="action-bar">
						<span className="action-bar-label">live on the book</span>
						{watchChannels.map(({ key, market }) => {
							const total = market.pools.reduce((a, p) => a + p, 0n);
							const best = market.pools.reduce(
								(acc, p, i) =>
									p > 0n && total > 0n && total / p > acc.x
										? { x: total / p, label: market.outcomes[i] }
										: acc,
								{ x: 0n, label: "" },
							);
							return (
								<button
									key={key}
									className={`action-chip ${channel === key ? "active" : ""}`}
									onClick={() => setChannel(key)}
								>
									<span className="action-title">{market.title.split("—")[0].trim()}</span>
									<span className="action-meta">
										{fmtBraggot(total)} pot
										{best.x > 1n ? ` · ${best.label} ×${String(best.x)}` : ""}
									</span>
								</button>
							);
						})}
					</div>
				)}

				<div className="den-topbar">
					<span className="den-chan-name">{channelLabel(channel)}</span>
					{!isGameChannel(channel) && chat.typing.length > 0 && (
						<span className="typing">
							{chat.typing.map(nickOfPub).join(", ")} typing
							<span className="typing-dots">…</span>
						</span>
					)}
				</div>

				{isGameChannel(channel) && (
					<div className="pane-scroll">
						{channel === "wall" && <Wall ctx={ctx} />}
						{channel === "dares" && <Dares ctx={ctx} />}
						{channel === "duels" && <Duels ctx={ctx} />}
						{channel === "book" && <Book ctx={ctx} />}
						{channel === "ledger" && <Board ctx={ctx} />}
						{channel === "vault" && <Join ctx={ctx} vault />}
					</div>
				)}

				{!isGameChannel(channel) && call?.joined && activeCallRoom === channel && (
					<div className="call-grid">
						<Tile
							stream={call.local}
							label="you"
							muted
							self
							speaking={call.speaking}
						/>
						{call.localScreen && (
							<Tile stream={call.localScreen} label="your screen" muted self />
						)}
						{call.peers.flatMap((p) =>
							p.streams.length > 0
								? p.streams.map((s, i) => (
										<Tile
											key={p.pubkey + s.id}
											stream={s}
											label={`${nickOfPub(p.pubkey)}${i > 0 ? " · screen" : ""}`}
											muted={call.deafened}
											speaking={i === 0 && p.speaking}
										/>
									))
								: [
										<Tile
											key={p.pubkey}
											label={`${nickOfPub(p.pubkey)} (${p.state})`}
											speaking={p.speaking}
										/>,
									],
						)}
					</div>
				)}

				{!isGameChannel(channel) && activeMarket && <MarketInline ctx={ctx} m={activeMarket} />}

				{!isGameChannel(channel) && (
				<div className="chat-feed" ref={feedRef}>
					{feed.length === 0 && (
						<div className="empty">nothing yet. statements are signed — own your words.</div>
					)}
					{feed.map((item, i) => {
						if (item.kind === "sys") {
							return (
								<div key={item.key} className="chat-sys">
									<span>{item.icon}</span> {item.text}
									<span className="chat-sys-tag">on-chain</span>
								</div>
							);
						}
						const m = item.m;
						const prevItem = [...feed.slice(0, i)].reverse().find((x) => x.kind === "msg") as
							| Extract<FeedItem, { kind: "msg" }>
							| undefined;
						const prev = prevItem?.m;
						const grouped =
							prev &&
							feed[i - 1]?.kind === "msg" &&
							prev.from === m.from &&
							m.at - prev.at < 300 &&
							!m.reply;
						const newDay =
							!prev ||
							new Date(prev.at * 1000).toDateString() !==
								new Date(m.at * 1000).toDateString();
						const mentioned = m.mentions.includes(myPub);
						const replied = m.reply ? msgById.get(m.reply) : undefined;
						return (
							<div key={m.id}>
								{newDay && (
									<div className="day-divider">
										<span>{new Date(m.at * 1000).toLocaleDateString()}</span>
									</div>
								)}
								<div
									className={`chat-msg ${grouped ? "grouped" : ""} ${
										mentioned ? "mentioned" : ""
									}`}
								>
									{!grouped && (
										<div className="chat-head">
											<span className={`chat-who ${m.from === myPub ? "me" : ""}`}>
												{nickOfPub(m.from)}
											</span>
											<span className="chat-at">
												{new Date(m.at * 1000).toLocaleTimeString([], {
													hour: "2-digit",
													minute: "2-digit",
												})}
											</span>
										</div>
									)}
									{replied && (
										<div className="chat-replyref">
											↩ {nickOfPub(replied.from)}: {replied.body.slice(0, 80)}
										</div>
									)}
									<div className="chat-body">{renderBody(m.body, members)}</div>
									{m.reactions.size > 0 && (
										<div className="chat-reactions">
											{[...m.reactions.entries()].map(([emoji, who]) => (
												<button
													key={emoji}
													className={`reaction ${who.has(myPub) ? "mine" : ""}`}
													title={[...who].map(nickOfPub).join(", ")}
													onClick={() => void openRoom(channel).react(m.id, emoji)}
												>
													{emoji} {who.size}
												</button>
											))}
										</div>
									)}
									<div className="chat-hover">
										{QUICK_EMOJI.map((e) => (
											<button
												key={e}
												onClick={() => void openRoom(channel).react(m.id, e)}
											>
												{e}
											</button>
										))}
										<button onClick={() => setReplyTo(m)}>↩</button>
									</div>
								</div>
							</div>
						);
					})}
				</div>

				)}

				{!isGameChannel(channel) && replyTo && (
					<div className="reply-bar">
						replying to <b>{nickOfPub(replyTo.from)}</b>: {replyTo.body.slice(0, 60)}
						<button className="act ghost" onClick={() => setReplyTo(null)}>
							×
						</button>
					</div>
				)}
				{!isGameChannel(channel) && (
				<div className="row chat-composer">
					<input
						value={draft}
						placeholder={`message ${channelLabel(channel)} — @nick to mention`}
						onChange={(e) => {
							setDraft(e.target.value);
							openRoom(channel).typing();
						}}
						onKeyDown={(e) => e.key === "Enter" && send()}
					/>
					<button className="act narrow" onClick={send} disabled={!draft.trim()}>
						send
					</button>
				</div>
				)}
			</div>

			<aside className="den-members">
				<div className="den-rail-title">crew — {members.length}</div>
				{members
					.sort(
						(a, b) =>
							Number(den?.online.has(b.pubHex) ?? false) -
								Number(den?.online.has(a.pubHex) ?? false) ||
							a.nickname.localeCompare(b.nickname),
					)
					.map((m) => {
						const online = den?.online.has(m.pubHex) || m.pubHex === myPub;
						const inVoice = [...(den?.voice.entries() ?? [])].find(([, set]) =>
							set.has(m.pubHex),
						)?.[0];
						return (
							<button
								key={m.pubHex}
								className={`member-row ${online ? "online" : ""}`}
								title={m.address}
								onClick={() => m.pubHex !== myPub && setChannel(`dm:${m.pubHex}`)}
							>
								<span className={`dot ${online ? "on" : ""}`} />
								<span className="member-nick">{m.nickname}</span>
								{inVoice && <span className="member-voice">🎙 {channelLabel(inVoice)}</span>}
								{snap.crown?.holder === m.address && <span>👑</span>}
							</button>
						);
					})}
			</aside>
		</section>
	);

	function RailItem({
		chan,
		icon,
		label,
		online,
	}: {
		chan: string;
		icon: string;
		label?: string;
		online?: boolean;
	}) {
		const room = roomOf(chan);
		const cr = chatRooms.get(room);
		const unread = cr ? denState?.isUnread(room, cr.latestAt()) && channel !== chan : false;
		const occupants = den?.voice.get(chan)?.size ?? 0;
		return (
			<button
				className={`den-chan ${channel === chan ? "active" : ""} ${unread ? "unread" : ""}`}
				onClick={() => setChannel(chan)}
			>
				<span className="den-chan-icon">{icon}</span> {label ?? chan}
				{online !== undefined && <span className={`dot ${online ? "on" : ""}`} />}
				{occupants > 0 && <span className="voice-count">🎙{occupants}</span>}
				{unread && <span className="unread-dot" />}
			</button>
		);
	}
}

const channelLabel = (chan: string) => {
	const game = GAME_CHANNELS.find((g) => g.key === chan);
	if (game) return `#${game.label}`;
	if (chan === "vault") return "vault";
	return chan.startsWith("market-") ? "watch party" : chan.startsWith("dm:") ? "dm" : `#${chan}`;
};

function renderBody(body: string, members: Member[]) {
	// linkify + highlight @mentions; plain React nodes, no dangerous HTML
	const parts = body.split(/(\s+)/);
	return parts.map((p, i) => {
		if (/^https?:\/\/\S+$/.test(p))
			return (
				<a key={i} href={p} target="_blank" rel="noreferrer">
					{p}
				</a>
			);
		const m = members.find((mm) => p === `@${mm.nickname}`);
		if (m) return <span key={i} className="mention">{p}</span>;
		return p;
	});
}

function Tile({
	stream,
	label,
	muted,
	self,
	speaking,
}: {
	stream?: MediaStream;
	label: string;
	muted?: boolean;
	self?: boolean;
	speaking?: boolean;
}) {
	const ref = useRef<HTMLVideoElement>(null);
	const hasVideo = !!stream && stream.getVideoTracks().length > 0;
	useEffect(() => {
		if (ref.current && stream) ref.current.srcObject = stream;
	}, [stream]);
	useEffect(() => {
		if (ref.current) ref.current.muted = !!muted;
	}, [muted]);
	return (
		<div className={`tile ${self ? "self" : ""} ${speaking ? "speaking" : ""}`}>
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
