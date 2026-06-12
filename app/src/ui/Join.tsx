import { useState } from "react";
import type { Ctx } from "../App";
import { fmtBraggot, txs } from "../chain/arena";
import { importIdentity } from "../chain/keys";
import { gateLoginUrl } from "../gate";

export function Join({ ctx, vault }: { ctx: Ctx; vault?: boolean }) {
	const { id, snap, run, busy } = ctx;
	const [nickname, setNickname] = useState("");
	const [showSecret, setShowSecret] = useState(false);
	const [importing, setImporting] = useState("");
	const [sponsee, setSponsee] = useState("");

	const member = snap.myMembership;

	const sponsor = (withGas: boolean) =>
		void run("sponsor", async () => {
			await txs.invite(id.signer, sponsee.trim());
			if (withGas) await txs.transfer(id.signer, sponsee.trim(), 25_000_000_000_000n);
		}).then(() => setSponsee(""));

	return (
		<section className="gatehouse">
			{!vault && (
				<>
					<div className="big">the gatehouse</div>
					<p>
						This browser holds your key. Your address:
						<br />
						<span className="addr">{id.address}</span>
					</p>
					<p className="bal-chip">
						balance: <b>{fmtBraggot(snap.myBalance)} BRAGGOT</b>
					</p>

					{!snap.myInvitePending ? (
						<>
							<p>Prove you're one of us. The doorman checks Discord.</p>
							<a href={gateLoginUrl(id.address)}>
								<button className="act">🎟 verify via discord</button>
							</a>
							<p className="bal-chip" style={{ marginTop: "1rem" }}>
								no discord? membership is on-chain — any member can sponsor the
								address above from their vault. this page will notice the invite.
							</p>
						</>
					) : (
						<>
							<div className="notice">
								invite verified — pick your name. it goes on the ledger.
							</div>
							<div className="row" style={{ maxWidth: 420, margin: "0 auto" }}>
								<input
									value={nickname}
									maxLength={32}
									placeholder="your arena name"
									onChange={(e) => setNickname(e.target.value)}
								/>
								<button
									className="act narrow"
									disabled={!nickname.trim() || !!busy}
									onClick={() =>
										void run("join", () => txs.join(id.signer, nickname.trim()))
									}
								>
									{busy === "join" ? "joining…" : "step in"}
								</button>
							</div>
						</>
					)}
				</>
			)}

			{vault && (
				<>
					<div className="big">the vault</div>
					{member && (
						<p>
							you are <b>{member.nickname}</b>, in the crew since block {member.joined}.
						</p>
					)}
					<p className="addr">{id.address}</p>
					<p className="bal-chip">
						balance: <b>{fmtBraggot(snap.myBalance)} BRAGGOT</b>
					</p>

					<div className="notice error">
						the 12 words below ARE your identity. anyone with them is you. back them
						up; never paste them anywhere but here.
					</div>
					{showSecret ? (
						<div className="mnemonic-box">{id.mnemonic}</div>
					) : (
						<button className="act ghost" onClick={() => setShowSecret(true)}>
							reveal recovery words
						</button>
					)}

					<div className="card sponsor-box">
						<div className="byline">
							<span className="who">sponsor a friend</span>
							<span>membership is a member-signed extrinsic — no gatekeeper needed</span>
						</div>
						<div className="row">
							<input
								value={sponsee}
								placeholder="their arena address (5…)"
								onChange={(e) => setSponsee(e.target.value)}
							/>
							<button
								className="act narrow"
								disabled={!sponsee.trim().startsWith("5") || !!busy}
								onClick={() => sponsor(false)}
							>
								invite
							</button>
							<button
								className="act narrow"
								disabled={!sponsee.trim().startsWith("5") || !!busy}
								onClick={() => sponsor(true)}
								title="invite + 25 BRAGGOT from your balance for their fees"
							>
								invite +25 BRAG
							</button>
						</div>
					</div>

					<details style={{ marginTop: "1.5rem" }}>
						<summary className="bal-chip" style={{ cursor: "pointer" }}>
							restore a different identity
						</summary>
						<div className="row" style={{ maxWidth: 520, margin: "0.8rem auto" }}>
							<input
								value={importing}
								placeholder="paste 12 recovery words"
								onChange={(e) => setImporting(e.target.value)}
							/>
							<button
								className="act narrow danger"
								disabled={importing.trim().split(/\s+/).length < 12}
								onClick={() => {
									importIdentity(importing);
									window.location.reload();
								}}
							>
								replace key
							</button>
						</div>
					</details>
				</>
			)}
		</section>
	);
}
