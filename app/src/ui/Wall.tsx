import { useState } from "react";
import type { Ctx } from "../App";
import { txs } from "../chain/arena";

const EMOJI: Record<number, string> = {
	0: "🔥", 1: "💀", 2: "🤡", 3: "👑", 4: "🐔", 5: "🫡",
};

export function Wall({ ctx }: { ctx: Ctx }) {
	const { id, snap, run, busy, nickOf } = ctx;
	const [draft, setDraft] = useState("");
	const amCrowned = snap.crown?.holder === id.address;

	return (
		<section>
			<h2 className="section-title">
				the wall <small>5 braggot · burned · forever</small>
			</h2>

			<div className="card">
				<div className="row">
					<input
						value={draft}
						maxLength={280}
						placeholder="say it so your grandchildren can read it…"
						onChange={(e) => setDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && draft.trim() && !busy)
								void run("post", () => txs.post(id.signer, draft.trim())).then(() =>
									setDraft(""),
								);
						}}
					/>
					<button
						className="act narrow"
						disabled={!draft.trim() || !!busy}
						onClick={() =>
							void run("post", () => txs.post(id.signer, draft.trim())).then(() =>
								setDraft(""),
							)
						}
					>
						{busy === "post" ? "carving…" : "carve it"}
					</button>
				</div>
			</div>

			{snap.posts.length === 0 && <div className="empty">the wall is bare. coward silence.</div>}

			{snap.posts.map((p) => {
				const pinned = snap.pinned === p.id;
				return (
					<article key={String(p.id)} className={`card ${pinned ? "pinned-card" : ""}`}>
						{pinned && <span className="pinned-flag">PINNED BY THE CROWN</span>}
						<div className="byline">
							<span className="who">{nickOf(p.author)}</span>
							<span>№ {String(p.id)}</span>
							<span>block {p.at}</span>
							<span>{p.reactions > 0 ? `${p.reactions} reactions` : ""}</span>
						</div>
						<p className="body-text">{p.text}</p>
						<div className="actions">
							{Object.entries(EMOJI).map(([code, glyph]) => (
								<button
									key={code}
									className="act ghost"
									disabled={!!busy || p.author === id.address}
									title={p.author === id.address ? "no self-applause" : "react (awards a point)"}
									onClick={() =>
										void run("react", () => txs.react(id.signer, p.id, Number(code)))
									}
								>
									{glyph}
								</button>
							))}
							{amCrowned && !pinned && (
								<button
									className="act ghost"
									disabled={!!busy}
									onClick={() => void run("pin", () => txs.pin(id.signer, p.id))}
								>
									👑 pin
								</button>
							)}
						</div>
					</article>
				);
			})}
		</section>
	);
}
