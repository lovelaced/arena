import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchSnapshot, type ArenaSnapshot } from "./chain/arena";
import { initChain, type RunMode } from "./chain/client";
import { loadOrCreateIdentity, type ArenaIdentity } from "./chain/keys";
import { consumeGateResult, type GateResult } from "./gate";
import { Board } from "./ui/Board";
import { Book } from "./ui/Book";
import { Dares } from "./ui/Dares";
import { Den } from "./ui/Den";
import { Duels } from "./ui/Duels";
import { Header } from "./ui/Header";
import { Join } from "./ui/Join";
import { Wall } from "./ui/Wall";

export type Tab = "den" | "wall" | "dares" | "duels" | "book" | "board" | "vault";

export interface Ctx {
	id: ArenaIdentity;
	snap: ArenaSnapshot;
	refresh: () => Promise<void>;
	run: (label: string, fn: () => Promise<void>) => Promise<void>;
	busy: string | null;
	nickOf: (address: string) => string;
}

export function App() {
	const [id] = useState<ArenaIdentity>(() => loadOrCreateIdentity());
	const [mode, setMode] = useState<RunMode | null>(null);
	const [snap, setSnap] = useState<ArenaSnapshot | null>(null);
	const [tab, setTab] = useState<Tab>("den");
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [gate, setGate] = useState<GateResult | null>(() => consumeGateResult());
	const connecting = useRef(false);

	const refresh = useCallback(async () => {
		try {
			setSnap(await fetchSnapshot(id.address));
			setError((e) => (e?.startsWith("connection") ? null : e));
		} catch (e) {
			setError(`connection: ${String(e).slice(0, 120)}`);
		}
	}, [id.address]);

	useEffect(() => {
		if (connecting.current) return;
		connecting.current = true;
		initChain().then(({ mode }) => {
			setMode(mode);
			void refresh();
		});
		const t = setInterval(() => void refresh(), 4000);
		return () => clearInterval(t);
	}, [refresh]);

	const run = useCallback(
		async (label: string, fn: () => Promise<void>) => {
			setBusy(label);
			setError(null);
			try {
				await fn();
				await refresh();
			} catch (e) {
				setError(`${label} failed: ${e instanceof Error ? e.message : String(e)}`);
			} finally {
				setBusy(null);
			}
		},
		[refresh],
	);

	const nickOf = useCallback(
		(address: string) =>
			snap?.members.get(address)?.nickname ??
			`${address.slice(0, 6)}…${address.slice(-4)}`,
		[snap],
	);

	const ctx = useMemo<Ctx | null>(
		() => (snap ? { id, snap, refresh, run, busy, nickOf } : null),
		[id, snap, refresh, run, busy, nickOf],
	);

	const isMember = !!snap?.myMembership;

	return (
		<div className="shell">
			<Header snap={snap} mode={mode} />

			{error && <div className="notice error">{error}</div>}
			{gate && (
				<div className={`notice ${gate.gate === "ok" ? "" : "error"}`}>
					gatekeeper: {gate.gate}
					{gate.status ? ` — ${gate.status}` : ""}
					{gate.reason ? ` (${gate.reason})` : ""}{" "}
					<button className="act ghost" onClick={() => setGate(null)}>
						dismiss
					</button>
				</div>
			)}

			{!snap && <div className="empty">chalking the board…</div>}

			{ctx && !isMember && <Join ctx={ctx} />}

			{ctx && isMember && (
				<>
					<nav className="tabs">
						{(["den", "wall", "dares", "duels", "book", "board", "vault"] as Tab[]).map((t) => (
							<button
								key={t}
								className={tab === t ? "active" : ""}
								onClick={() => setTab(t)}
							>
								{t === "board" ? "ledger" : t}
							</button>
						))}
					</nav>
					{tab === "den" && <Den ctx={ctx} />}
					{tab === "wall" && <Wall ctx={ctx} />}
					{tab === "dares" && <Dares ctx={ctx} />}
					{tab === "duels" && <Duels ctx={ctx} />}
					{tab === "book" && <Book ctx={ctx} />}
					{tab === "board" && <Board ctx={ctx} />}
					{tab === "vault" && <Join ctx={ctx} vault />}
				</>
			)}
		</div>
	);
}
