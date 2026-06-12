import type { ArenaSnapshot } from "../chain/arena";
import type { RunMode } from "../chain/client";

export function Header({ snap, mode }: { snap: ArenaSnapshot | null; mode: RunMode | null }) {
	return (
		<header className="masthead">
			<h1>
				arena<span className="crown-glyph">👑</span>
			</h1>
			{snap?.motto && <p className="motto">{snap.motto}</p>}
			<div className="season-line">
				season {snap ? snap.season + 1 : "—"}
				<span className="dot">◆</span>
				block {snap?.blockNumber ?? "—"}
				<span className="dot">◆</span>
				{snap ? `${snap.members.size} in the crew` : "connecting"}
				{mode === "host" && (
					<>
						<span className="dot">◆</span>inside the polkadot app
					</>
				)}
			</div>
		</header>
	);
}
