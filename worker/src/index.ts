/// arena gatekeeper — Discord OAuth gate + on-chain inviter bot.
///
/// Flow:
///   1. App sends the user to  GET /login?address=<ss58>
///      → 302 to Discord authorize (scope: identify guilds) with an
///        HMAC-signed `state` carrying the address.
///   2. Discord redirects to   GET /callback?code&state
///      → verify state, exchange code, check membership of DISCORD_GUILD_ID,
///        then submit crew.invite(address) on the arena chain as the bot.
///      → 302 back to APP_URL/#gate=<status>
///   3. The user's in-browser key signs crew.join(nickname) from the app.
///
/// The worker never sees user keys; it only proves Discord membership and
/// spends one invite.

import { inviteOnChain } from "./arena";
import { syncCs2, type Cs2Env } from "./cs2";

export interface Env extends Cs2Env {
	DISCORD_CLIENT_ID: string;
	DISCORD_CLIENT_SECRET: string;
	DISCORD_GUILD_ID: string;
	INVITER_SEED: string;
	STATE_SECRET: string;
	ARENA_RPC: string;
	APP_URL: string;
}

const DISCORD_API = "https://discord.com/api/v10";

async function hmac(secret: string, data: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
	return btoa(String.fromCharCode(...new Uint8Array(sig)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

function looksLikeSs58(address: string): boolean {
	return /^[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(address);
}

async function makeState(env: Env, address: string): Promise<string> {
	const nonce = crypto.randomUUID();
	const payload = `${address}.${nonce}`;
	return `${payload}.${await hmac(env.STATE_SECRET, payload)}`;
}

async function verifyState(env: Env, state: string): Promise<string | null> {
	const parts = state.split(".");
	if (parts.length !== 3) return null;
	const [address, nonce, sig] = parts;
	const expected = await hmac(env.STATE_SECRET, `${address}.${nonce}`);
	return sig === expected ? address : null;
}

function appRedirect(env: Env, params: Record<string, string>): Response {
	const fragment = new URLSearchParams(params).toString();
	return Response.redirect(`${env.APP_URL}/#${fragment}`, 302);
}

async function handleLogin(req: Request, env: Env): Promise<Response> {
	const address = new URL(req.url).searchParams.get("address") ?? "";
	if (!looksLikeSs58(address)) {
		return new Response("missing or invalid ?address=<ss58>", { status: 400 });
	}
	const redirectUri = `${new URL(req.url).origin}/callback`;
	const authorize = new URL("https://discord.com/oauth2/authorize");
	authorize.searchParams.set("client_id", env.DISCORD_CLIENT_ID);
	authorize.searchParams.set("redirect_uri", redirectUri);
	authorize.searchParams.set("response_type", "code");
	authorize.searchParams.set("scope", "identify guilds");
	authorize.searchParams.set("prompt", "none");
	authorize.searchParams.set("state", await makeState(env, address));
	return Response.redirect(authorize.toString(), 302);
}

async function handleCallback(req: Request, env: Env): Promise<Response> {
	const url = new URL(req.url);
	const code = url.searchParams.get("code");
	const state = url.searchParams.get("state");
	if (!code || !state) return appRedirect(env, { gate: "error", reason: "missing-code" });

	const address = await verifyState(env, state);
	if (!address) return appRedirect(env, { gate: "error", reason: "bad-state" });

	// Exchange the code.
	const tokenRes = await fetch(`${DISCORD_API}/oauth2/token`, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: env.DISCORD_CLIENT_ID,
			client_secret: env.DISCORD_CLIENT_SECRET,
			grant_type: "authorization_code",
			code,
			redirect_uri: `${url.origin}/callback`,
		}),
	});
	if (!tokenRes.ok) return appRedirect(env, { gate: "error", reason: "token-exchange" });
	const token = (await tokenRes.json()) as { access_token: string };

	// Is this Discord user in the crew's server?
	const guildsRes = await fetch(`${DISCORD_API}/users/@me/guilds`, {
		headers: { Authorization: `Bearer ${token.access_token}` },
	});
	if (!guildsRes.ok) return appRedirect(env, { gate: "error", reason: "guilds-fetch" });
	const guilds = (await guildsRes.json()) as Array<{ id: string }>;
	if (!guilds.some((g) => g.id === env.DISCORD_GUILD_ID)) {
		return appRedirect(env, { gate: "denied", reason: "not-in-server" });
	}

	// Discord verified — spend the invite on-chain.
	try {
		const result = await inviteOnChain(env.ARENA_RPC, env.INVITER_SEED, address);
		return appRedirect(env, {
			gate: result.ok ? "ok" : "error",
			status: result.status,
			...(result.txHash ? { tx: result.txHash } : {}),
			...(result.detail ? { reason: result.detail.slice(0, 200) } : {}),
		});
	} catch (e) {
		return appRedirect(env, { gate: "error", reason: `chain: ${String(e).slice(0, 180)}` });
	}
}

export default {
	async fetch(req: Request, env: Env): Promise<Response> {
		const { pathname } = new URL(req.url);
		switch (pathname) {
			case "/login":
				return handleLogin(req, env);
			case "/callback":
				return handleCallback(req, env);
			case "/cs2/sync": {
				// Manual trigger for the CS2 oracle (same job as the cron).
				const log = await syncCs2(env).catch((e) => [`error: ${String(e)}`]);
				return Response.json({ log });
			}
			case "/health":
				return Response.json({ ok: true, service: "arena-gatekeeper" });
			default:
				return new Response("arena gatekeeper. see /login", { status: 404 });
		}
	},

	/// Cron: keep the book stocked with real CS2 matches and settle results.
	async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
		const log = await syncCs2(env).catch((e) => [`error: ${String(e)}`]);
		for (const line of log) console.log("[cs2]", line);
	},
} satisfies ExportedHandler<Env>;
