import { useState } from "react";
import type { Ctx } from "../App";
import { fmtBraggot, parseBraggot, txs, type DuelView } from "../chain/arena";
import { forgetCommitment, makeCommitment, recallCommitment } from "../chain/commit";

const MOVES: Record<DuelView["game"], { label: string; moves: string[] }> = {
	RockPaperScissors: { label: "rock·paper·scissors", moves: ["🪨 rock", "📄 paper", "✂️ scissors"] },
	CoinFlip: { label: "coin flip", moves: ["👑 heads", "🐍 tails"] },
};

export function Duels({ ctx }: { ctx: Ctx }) {
	const { id, snap, run, busy, nickOf } = ctx;
	const [opponent, setOpponent] = useState("");
	const [game, setGame] = useState<DuelView["game"]>("RockPaperScissors");
	const [stake, setStake] = useState("5");

	const others = [...snap.members.values()].filter((m) => m.address !== id.address);

	return (
		<section>
			<h2 className="section-title">
				duels <small>commit · reveal · no take-backs</small>
			</h2>

			<div className="card">
				<div className="row">
					<select value={opponent} onChange={(e) => setOpponent(e.target.value)}>
						<option value="">pick your victim…</option>
						{others.map((m) => (
							<option key={m.address} value={m.address}>
								{m.nickname}
							</option>
						))}
					</select>
					<select
						className="narrow"
						value={game}
						onChange={(e) => setGame(e.target.value as DuelView["game"])}
					>
						<option value="RockPaperScissors">RPS</option>
						<option value="CoinFlip">coin flip</option>
					</select>
					<input
						className="narrow"
						value={stake}
						placeholder="stake"
						onChange={(e) => setStake(e.target.value)}
					/>
					<button
						className="act narrow"
						disabled={!opponent || !!busy}
						onClick={() =>
							void run("challenge", () =>
								txs.challenge(id.signer, opponent, game, parseBraggot(stake)),
							)
						}
					>
						{busy === "challenge" ? "staking…" : "throw down"}
					</button>
				</div>
			</div>

			{snap.duels.length === 0 && <div className="empty">nobody's beefing. shameful peace.</div>}

			{snap.duels.map((d) => (
				<DuelCard key={String(d.id)} d={d} />
			))}
		</section>
	);

	function DuelCard({ d }: { d: DuelView }) {
		const meIdx = d.challenger === id.address ? 0 : d.opponent === id.address ? 1 : -1;
		const stored = recallCommitment(d.id);
		const timedOut = snap.blockNumber > d.deadline;
		const spec = MOVES[d.game];

		return (
			<article className="card">
				<div className="byline">
					<span className="who">{nickOf(d.challenger)}</span>
					<span>⚔</span>
					<span className="who">{nickOf(d.opponent)}</span>
					<span>№ {String(d.id)}</span>
					<span className="stamp gold">{fmtBraggot(d.stake)} each</span>
					<span className="stamp dim">{spec.label}</span>
					<span className="stamp dim">{d.phase}</span>
					{timedOut && <span className="stamp red">PAST DEADLINE</span>}
				</div>

				<div className="actions">
					{d.phase === "AwaitingAccept" && meIdx === 1 && (
						<button className="act" disabled={!!busy} onClick={() => void run("accept", () => txs.acceptDuel(id.signer, d.id))}>
							accept ({fmtBraggot(d.stake)} on the line)
						</button>
					)}
					{d.phase === "AwaitingAccept" && meIdx === 0 && (
						<button className="act ghost" disabled={!!busy} onClick={() => void run("cancel", () => txs.cancelDuel(id.signer, d.id))}>
							back out quietly
						</button>
					)}

					{d.phase === "Committing" && meIdx >= 0 && !d.commits[meIdx] &&
						spec.moves.map((label, mv) => (
							<button
								key={mv}
								className="act"
								disabled={!!busy}
								onClick={() =>
									void run("commit", async () => {
										const { commitment } = makeCommitment(d.id, id.publicKey, mv);
										await txs.commitDuel(id.signer, d.id, commitment);
									})
								}
							>
								{label}
							</button>
						))}
					{d.phase === "Committing" && meIdx >= 0 && d.commits[meIdx] && (
						<span className="stamp green">COMMITTED — waiting on the coward</span>
					)}

					{d.phase === "Revealing" && meIdx >= 0 && !d.reveals[meIdx] && stored && (
						<button
							className="act"
							disabled={!!busy}
							onClick={() =>
								void run("reveal", async () => {
									await txs.revealDuel(id.signer, d.id, stored.mv, stored.salt);
									forgetCommitment(d.id);
								})
							}
						>
							reveal {spec.moves[stored.mv]}
						</button>
					)}
					{d.phase === "Revealing" && meIdx >= 0 && !d.reveals[meIdx] && !stored && (
						<span className="stamp red">SALT LOST — this browser didn't commit</span>
					)}
					{d.phase === "Revealing" && meIdx >= 0 && d.reveals[meIdx] && (
						<span className="stamp green">REVEALED</span>
					)}

					{timedOut && (
						<button className="act danger" disabled={!!busy} onClick={() => void run("timeout", () => txs.claimTimeout(id.signer, d.id))}>
							⏱ claim timeout
						</button>
					)}
				</div>
			</article>
		);
	}
}
