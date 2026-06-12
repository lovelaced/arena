import { useState } from "react";
import type { Ctx } from "../App";
import { txs } from "../chain/arena";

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
		</section>
	);
}
