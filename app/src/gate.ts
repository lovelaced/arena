/// Discord gate handshake with the arena-gatekeeper worker.
/// Outbound: /login?address=<ss58>. Inbound: #gate=ok&status=invited&tx=…

import { GATEKEEPER_URL } from "./chain/client";

export interface GateResult {
	gate: "ok" | "denied" | "error";
	status?: string;
	reason?: string;
	tx?: string;
}

export function gateLoginUrl(address: string): string {
	return `${GATEKEEPER_URL}/login?address=${encodeURIComponent(address)}`;
}

export function consumeGateResult(): GateResult | null {
	const fragment = window.location.hash.slice(1);
	if (!fragment.includes("gate=")) return null;
	const params = new URLSearchParams(fragment);
	history.replaceState(null, "", window.location.pathname + window.location.search);
	return {
		gate: (params.get("gate") as GateResult["gate"]) ?? "error",
		status: params.get("status") ?? undefined,
		reason: params.get("reason") ?? undefined,
		tx: params.get("tx") ?? undefined,
	};
}
