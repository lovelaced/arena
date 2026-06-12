import { useState } from "react";
import type { Ctx } from "../App";
import { fmtBraggot, parseBraggot, txs, type MarketView } from "../chain/arena";

export function Book({ ctx }: { ctx: Ctx }) {
	const { id, snap, run, busy, nickOf } = ctx;
	const [title, setTitle] = useState("");
	const [outcomes, setOutcomes] = useState("");
	const [hoursOpen, setHoursOpen] = useState("24");

	const amOracle = snap.oracle === id.address;
	const blocksPerHour = 600; // 6s blocks

	const create = () => {
		const labels = outcomes
			.split(/[,/]| vs /i)
			.map((s) => s.trim())
			.filter(Boolean);
		const closesAt =
			snap.blockNumber + Math.max(1, Math.round(Number(hoursOpen) * blocksPerHour));
		void run("open market", () =>
			txs.createMarket(id.signer, title.trim(), labels, closesAt),
		).then(() => {
			setTitle("");
			setOutcomes("");
		});
	};

	return (
		<section>
			<h2 className="section-title">
				the book <small>parimutuel · house takes nothing</small>
			</h2>

			<div className="card">
				<div className="row">
					<input
						value={title}
						maxLength={128}
						placeholder="NAVI vs FaZe — IEM grand final"
						onChange={(e) => setTitle(e.target.value)}
					/>
				</div>
				<div className="row" style={{ marginTop: "0.5rem" }}>
					<input
						value={outcomes}
						placeholder="outcomes: NAVI, FaZe (or: yes, no, maybe)"
						onChange={(e) => setOutcomes(e.target.value)}
					/>
					<input
						className="narrow"
						value={hoursOpen}
						title="hours until betting closes"
						onChange={(e) => setHoursOpen(e.target.value)}
					/>
					<button
						className="act narrow"
						disabled={!title.trim() || !outcomes.trim() || !!busy}
						onClick={create}
					>
						{busy === "open market" ? "chalking…" : "open market"}
					</button>
				</div>
			</div>

			{snap.markets.length === 0 && (
				<div className="empty">no action. somebody open a market.</div>
			)}

			{snap.markets.map((m) => (
				<MarketCard key={String(m.id)} m={m} />
			))}
		</section>
	);

	function MarketCard({ m }: { m: MarketView }) {
		const [stakes, setStakes] = useState<Record<number, string>>({});
		const total = m.pools.reduce((a, p) => a + p, 0n);
		const open = m.state === "Open" && snap.blockNumber < m.closesAt;
		const awaitingCall = m.state === "Open" && snap.blockNumber >= m.closesAt;
		const myBet = m.bets.get(id.address);
		const blocksLeft = m.closesAt - snap.blockNumber;

		const impliedX = (pool: bigint): string => {
			if (pool === 0n || total === 0n) return "—";
			return `×${(Number((total * 100n) / pool) / 100).toFixed(2)}`;
		};

		return (
			<article className="card market">
				<div className="byline">
					<span className="who">{nickOf(m.creator)}</span>
					<span>№ {String(m.id)}</span>
					<span className="stamp gold">{fmtBraggot(total)} in the pot</span>
					{open && (
						<span className="stamp green">
							OPEN — {blocksLeft > 600 ? `~${Math.round(blocksLeft / 600)}h` : `${blocksLeft} blocks`}
						</span>
					)}
					{awaitingCall && <span className="stamp dim">AWAITING THE CALL</span>}
					{m.state === "Settled" && <span className="stamp gold">SETTLED</span>}
					{m.state === "Voided" && <span className="stamp red">VOIDED</span>}
				</div>
				<p className="body-text market-title">{m.title}</p>

				<div className="outcomes">
					{m.outcomes.map((label, i) => {
						const pool = m.pools[i] ?? 0n;
						const pct = total > 0n ? Number((pool * 100n) / total) : 0;
						const won = m.state === "Settled" && m.winner === i;
						const backers = [...m.bets.entries()].filter(([, b]) => b.outcome === i);
						return (
							<div key={i} className={`outcome ${won ? "won" : ""}`}>
								<div className="outcome-head">
									<span className="outcome-label">
										{won ? "👑 " : ""}
										{label}
									</span>
									<span className="outcome-odds">{impliedX(pool)}</span>
								</div>
								<div className="pool-bar">
									<div className="pool-fill" style={{ width: `${Math.max(pct, 2)}%` }} />
								</div>
								<div className="outcome-meta">
									<span>{fmtBraggot(pool)} BRAG · {pct}%</span>
									<span className="backers">
										{backers.map(([who, b]) => `${nickOf(who)} (${fmtBraggot(b.stake)})`).join(" · ")}
									</span>
								</div>
								{open && (!myBet || myBet.outcome === i) && (
									<div className="row" style={{ marginTop: "0.4rem" }}>
										<input
											value={stakes[i] ?? ""}
											placeholder={myBet ? "add to stake" : "stake"}
											onChange={(e) => setStakes((s) => ({ ...s, [i]: e.target.value }))}
										/>
										<button
											className="act narrow"
											disabled={!stakes[i] || !!busy}
											onClick={() =>
												void run("bet", () =>
													txs.placeBet(id.signer, m.id, i, parseBraggot(stakes[i])),
												).then(() => setStakes((s) => ({ ...s, [i]: "" })))
											}
										>
											back it
										</button>
									</div>
								)}
								{awaitingCall && amOracle && (
									<button
										className="act ghost"
										disabled={!!busy}
										style={{ marginTop: "0.4rem" }}
										onClick={() =>
											void run("settle", () => txs.settleMarket(id.signer, m.id, i))
										}
									>
										⚖ call it for {label}
									</button>
								)}
							</div>
						);
					})}
				</div>

				{myBet && m.state === "Open" && (
					<p className="byline" style={{ marginTop: "0.5rem" }}>
						your position: <span className="who">{m.outcomes[myBet.outcome]}</span> —{" "}
						{fmtBraggot(myBet.stake)} BRAGGOT. no side-switching.
					</p>
				)}
				{(open || awaitingCall) && amOracle && (
					<div className="actions">
						<button
							className="act danger"
							disabled={!!busy}
							onClick={() => void run("void", () => txs.voidMarket(id.signer, m.id))}
						>
							void & refund
						</button>
					</div>
				)}
			</article>
		);
	}
}
