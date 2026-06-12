import { useState } from "react";
import type { Ctx } from "../App";
import { fmtBraggot, parseBraggot, txs, type DareView } from "../chain/arena";

export function Dares({ ctx }: { ctx: Ctx }) {
	const { id, snap, run, busy, nickOf } = ctx;
	const [text, setText] = useState("");
	const [bounty, setBounty] = useState("10");
	const [proofs, setProofs] = useState<Record<string, string>>({});

	const create = () =>
		void run("create dare", () =>
			txs.createDare(id.signer, text.trim(), parseBraggot(bounty)),
		).then(() => setText(""));

	return (
		<section>
			<h2 className="section-title">
				dares <small>bounty held until proof</small>
			</h2>

			<div className="card">
				<div className="row">
					<input
						value={text}
						maxLength={256}
						placeholder="I dare somebody to…"
						onChange={(e) => setText(e.target.value)}
					/>
					<input
						className="narrow"
						value={bounty}
						placeholder="bounty"
						onChange={(e) => setBounty(e.target.value)}
					/>
					<button
						className="act narrow"
						disabled={!text.trim() || !!busy}
						onClick={create}
					>
						{busy === "create dare" ? "holding…" : "put it up"}
					</button>
				</div>
			</div>

			{snap.dares.length === 0 && <div className="empty">no open dares. disappointing.</div>}

			{snap.dares.map((d) => (
				<DareCard
					key={String(d.id)}
					d={d}
					ctx={ctx}
					proof={proofs[String(d.id)] ?? ""}
					setProof={(v) => setProofs((p) => ({ ...p, [String(d.id)]: v }))}
				/>
			))}
		</section>
	);

	function DareCard({
		d,
		ctx,
		proof,
		setProof,
	}: {
		d: DareView;
		ctx: Ctx;
		proof: string;
		setProof: (v: string) => void;
	}) {
		const { id, snap, run, busy, nickOf } = ctx;
		const mine = d.creator === id.address;
		const iAmDevil = d.daredevil === id.address;
		const past = (bn?: number) => bn !== undefined && snap.blockNumber > bn;

		return (
			<article className="card">
				<div className="byline">
					<span className="who">{nickOf(d.creator)}</span>
					<span>№ {String(d.id)}</span>
					<span className="stamp gold">{fmtBraggot(d.bounty)} BRAGGOT</span>
					<span className={`stamp ${d.state === "Disputed" ? "red" : "dim"}`}>{d.state}</span>
				</div>
				<p className="body-text">{d.text}</p>
				{d.daredevil && (
					<p className="byline">
						taken by <span className="who">{nickOf(d.daredevil)}</span>
						{d.state === "Accepted" && d.deadline ? ` — proof due block ${d.deadline}` : ""}
					</p>
				)}
				{d.proof && (
					<p className="body-text" style={{ fontStyle: "italic" }}>
						proof: {d.proof}
					</p>
				)}

				<div className="actions">
					{d.state === "Open" && !mine && (
						<button className="act" disabled={!!busy} onClick={() => void run("accept", () => txs.acceptDare(id.signer, d.id))}>
							I'll do it
						</button>
					)}
					{d.state === "Open" && mine && (
						<button className="act ghost" disabled={!!busy} onClick={() => void run("cancel", () => txs.cancelDare(id.signer, d.id))}>
							withdraw
						</button>
					)}
					{d.state === "Accepted" && iAmDevil && (
						<>
							<input
								value={proof}
								maxLength={512}
								placeholder="proof: a link, a bulletin CID, a confession…"
								onChange={(e) => setProof(e.target.value)}
							/>
							<button
								className="act"
								disabled={!proof.trim() || !!busy}
								onClick={() => void run("proof", () => txs.submitProof(id.signer, d.id, proof.trim()))}
							>
								submit proof
							</button>
						</>
					)}
					{d.state === "Accepted" && past(d.deadline) && !iAmDevil && (
						<button className="act danger" disabled={!!busy} onClick={() => void run("chicken", () => txs.reportChicken(id.signer, d.id))}>
							🐔 report chicken
						</button>
					)}
					{d.state === "Proven" && mine && (
						<>
							<button className="act" disabled={!!busy} onClick={() => void run("confirm", () => txs.confirmDare(id.signer, d.id))}>
								pay up
							</button>
							<button className="act danger" disabled={!!busy} onClick={() => void run("reject", () => txs.rejectDare(id.signer, d.id))}>
								reject → crew votes
							</button>
						</>
					)}
					{d.state === "Disputed" && !past(d.deadline) && !mine && !iAmDevil && (
						<>
							<span className="stamp dim">
								{d.ayes ?? 0} aye / {d.nays ?? 0} nay — until block {d.deadline}
							</span>
							<button className="act" disabled={!!busy} onClick={() => void run("vote", () => txs.voteDare(id.signer, d.id, true))}>
								they did it
							</button>
							<button className="act danger" disabled={!!busy} onClick={() => void run("vote", () => txs.voteDare(id.signer, d.id, false))}>
								they did not
							</button>
						</>
					)}
					{d.state === "Disputed" && past(d.deadline) && (
						<button className="act" disabled={!!busy} onClick={() => void run("resolve", () => txs.resolveDare(id.signer, d.id))}>
							⚖ resolve
						</button>
					)}
				</div>
			</article>
		);
	}
}
