# arena gatekeeper

Cloudflare Worker that gates crew membership behind Discord and spends on-chain
invites. It never holds user keys — users sign `crew.join` themselves with their
in-browser key.

```
app → /login?address=<ss58> → Discord OAuth (identify guilds)
    → /callback → in crew server? → crew.invite(address) signed by bot
    → app/#gate=ok&status=invited
```

## Setup

1. Create a Discord application (discord.com/developers) → OAuth2 → add
   redirect `https://<worker>.workers.dev/callback`. Note client id/secret.
2. The inviter bot is just a crew member account: generate a keypair, add it to
   the crew (genesis `founders` list or an `invite`/`join` from you), fund it
   with a little BRAGGOT for fees.
3. Configure:

```bash
cd worker && npm i
# edit wrangler.toml [vars]: DISCORD_CLIENT_ID, DISCORD_GUILD_ID, ARENA_RPC, APP_URL
wrangler secret put DISCORD_CLIENT_SECRET
wrangler secret put INVITER_SEED    # 0x… 32-byte mini-secret of the bot account
wrangler secret put STATE_SECRET    # long random string
npm run deploy
```

Local dev: `npm run dev` against `just dev`'s node (`ARENA_RPC=ws://127.0.0.1:9944`).

Idempotent: already-member / already-invited both come back as `gate=ok`.
