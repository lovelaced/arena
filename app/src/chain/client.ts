/// Chain client, resolved ONCE at init (Triangle golden rule):
/// inside a host container → host-routed provider for the arena genesis hash,
/// standalone (or chain unknown to host) → plain WebSocket RPC.
/// <reference types="vite/client" />

import { createClient, type PolkadotClient } from "polkadot-api";
import { getWsProvider } from "polkadot-api/ws";

const env = import.meta.env as Record<string, string | undefined>;
export const ARENA_RPC: string = env.VITE_ARENA_RPC ?? "ws://127.0.0.1:9944";
const ARENA_GENESIS = env.VITE_ARENA_GENESIS as `0x${string}` | undefined;
export const GATEKEEPER_URL: string = env.VITE_GATEKEEPER_URL ?? "http://127.0.0.1:8787";

export type RunMode = "host" | "standalone";

let client: PolkadotClient | undefined;
let mode: RunMode = "standalone";

export async function initChain(): Promise<{ client: PolkadotClient; mode: RunMode }> {
	if (client) return { client, mode };
	if (ARENA_GENESIS) {
		try {
			const { isInsideContainer, getHostProvider } = await import("@parity/product-sdk-host");
			if (await isInsideContainer()) {
				const provider = await getHostProvider(ARENA_GENESIS);
				if (provider) {
					client = createClient(provider);
					mode = "host";
					return { client, mode };
				}
			}
		} catch {
			// product-sdk-host unavailable or host doesn't know our chain → WS below.
		}
	}
	client = createClient(getWsProvider(ARENA_RPC));
	mode = "standalone";
	return { client, mode };
}

export function arenaApi() {
	if (!client) throw new Error("initChain() first");
	return client.getUnsafeApi();
}
