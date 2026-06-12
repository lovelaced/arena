import { useState } from "react";
import type { Ctx } from "../App";
import { fmtBraggot, txs, type GameKind } from "../chain/arena";

const KIND_LABEL: Record<GameKind, (w: string, l: string | undefined, amt: string) => string> = {
	Duel: (w, l, amt) => `${w} beat ${l} in a duel (+${amt})`,
	DuelForfeit: (w, l, amt) => `${l} chickened out of a duel — ${w} collected ${amt}`,
	Dare: (w, l, amt) => `${w} completed ${l}'s dare (+${amt})`,
	Chicken: (w, l, amt) => `${l} blew a dare deadline (${amt} bounty survived, shame logged)`,
	Bet: (w, _l, amt) => `${w} called it on the book (+${amt})`,
};

const KIND_ICON: Record<GameKind, string> = {
	Duel: "⚔️",
	DuelForfeit: "🐔",
	Dare: "🎯",
	Chicken: "🐔",
	Bet: "🎰",
};

export function Board({ ctx }: { ctx: Ctx }) {
	const { id, snap, run, busy, nickOf } = ctx;
	const [motto, setMotto] = useState("");
	const amCrowned = snap.crown?.holder === id.address;

	const rows = snap.board;
	const top = rows[0]?.points ?? 0n;

	return (
		<section>
			<h2 className="section-title">
				the ledger <small>season {snap.season + 1} — winner takes the crown</small>
			</h2>

			{snap.crown && (
				<div className="notice">
					👑 crown: <b>{nickOf(snap.crown.holder)}</b> (champion of season{" "}
					{snap.crown.season + 1})
				</div>
			)}

			{rows.length === 0 && <div className="empty">nobody has scored. a season of cowards.</div>}

			{rows.length > 0 && (
				<table className="board-table">
					<tbody>
						{rows.map((r, i) => (
							<tr
								key={r.address}
								className={`${r.address === id.address ? "me" : ""} ${
									r.points === top && i === 0 ? "champ" : ""
								}`}
							>
								<td className="rank">{String(i + 1).padStart(2, "0")}</td>
								<td className="name">{nickOf(r.address)}</td>
								<td className="pts">{String(r.points)} pts</td>
							</tr>
						))}
					</tbody>
				</table>
			)}

			{amCrowned && (
				<div className="card" style={{ marginTop: "1.5rem" }}>
					<div className="byline">
						<span className="who">crown privilege</span>
						<span>set the chain motto</span>
					</div>
					<div className="row">
						<input
							value={motto}
							maxLength={64}
							placeholder="inscribe your reign…"
							onChange={(e) => setMotto(e.target.value)}
						/>
						<button
							className="act narrow"
							disabled={!motto.trim() || !!busy}
							onClick={() =>
								void run("motto", () => txs.setMotto(id.signer, motto.trim())).then(() =>
									setMotto(""),
								)
							}
						>
							decree
						</button>
					</div>
				</div>
			)}

			<h2 className="section-title" style={{ marginTop: "2rem" }}>
				the record <small>last {snap.history.length} settled results, straight from chain state</small>
			</h2>

			{snap.history.length > 0 && (
				<div className="wl-strip">
					{[...snap.members.values()]
						.map((m) => {
							const w = snap.history.filter((h) => h.winner === m.address).length;
							const l = snap.history.filter((h) => h.loser === m.address).length;
							return { nick: m.nickname, w, l };
						})
						.filter((r) => r.w + r.l > 0)
						.sort((a, b) => b.w - a.w)
						.map((r) => (
							<span key={r.nick} className="wl-chip">
								<b>{r.nick}</b> {r.w}W–{r.l}L
							</span>
						))}
				</div>
			)}

			{snap.history.length === 0 && (
				<div className="empty">no results yet. play something.</div>
			)}
			{snap.history.map((h) => (
				<div key={String(h.id)} className="record-row">
					<span className="record-icon">{KIND_ICON[h.kind]}</span>
					<span className="record-text">
						{KIND_LABEL[h.kind](
							nickOf(h.winner),
							h.loser ? nickOf(h.loser) : undefined,
							`${fmtBraggot(h.amount)} BRAG`,
						)}
					</span>
					<span className="record-meta">
						s{h.season + 1} · block {h.block}
					</span>
				</div>
			))}
		</section>
	);
}
