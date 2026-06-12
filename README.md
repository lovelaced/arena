<div align="center">

# arena ⚔️👑

*Your friend group's own Polkadot parachain — and its own Discord replacement. Voice, video, screen share, and chat ride the chain's gossip network; trash-talk, dares, duels, and a betting book settle in BRAGGOT, forever.*

[![License: MIT-0](https://img.shields.io/badge/license-MIT--0-blue?style=flat-square)](./LICENSE)
[![Polkadot SDK](https://img.shields.io/badge/polkadot--sdk-2604.2.0-E6007A?style=flat-square&logo=polkadot)](https://github.com/paritytech/polkadot-sdk)
[![Runs on](https://img.shields.io/badge/runs%20on-polkadot--omni--node-green?style=flat-square)](https://crates.io/crates/polkadot-omni-node)
[![Status](https://img.shields.io/badge/status-paseo--bound-d4a23c?style=flat-square)](./docs/paseo-runbook.md)

<img src="assets/screenshots/den-watch-party.png" alt="The den during a watch party: in a voice call with a live NAVI vs FaZe betting market and chat in one view" width="760">

> If it isn't on the chain, it didn't happen.

</div>

---

arena is a real parachain for a small crew of friends, with the social layer
built in. You hang out in **the den** — voice channels, screen share, text
chat — and every message is a signed statement on your own gossip network, not
somebody's server. When a Counter-Strike final is on, someone shares the
stream, the crew bets BRAGGOT on the book without leaving the call, and the
chain settles it. When your friend claims they never lost that coinflip, you
pull up the block.

Membership is gated by your Discord server (the last thing Discord is still
for); keys live in each member's browser; nobody runs a wallet extension.

## Features

- **The den** — Voice, video, and screen sharing with speaking indicators and deafen; text channels you create yourself, DMs, replies, reactions, @mentions, typing indicators, and unread badges. WebRTC media is peer-to-peer encrypted; signaling and chat are sr25519-signed statements gossiped by your own chain. No Discord, no servers, no accounts.
- **Watch parties** — Every open market gets a channel: shared screen, live implied odds, and a bet slip in one view. Bet the CS final while you watch it together.
- **The book** — Parimutuel betting on anything. No house, no odds-maker: losers' pools split among winners pro-rata, settled by the crew's oracle bot.
- **The Wall** — Burn 5 BRAGGOT to carve a message into chain state forever. Reactions score points; the reigning champion pins the best burn.
- **Dares with bounties** — Lock a bounty, deliver proof before the deadline, or get a `ChickenedOut` event on your permanent record. Disputes go to a crew vote.
- **Provably fair duels** — RPS and coin flips with held stakes. Commit-reveal hashing means nobody moves second; stalling forfeits your stake.
- **Seasons & the crown** — Monthly leaderboard across every game. The champion gets real on-chain power: set the chain's motto, pin the wall.
- **The record** — Every settled duel, dare, forfeit, and winning bet is chronicled in chain state: per-member win/loss tallies and a feed of who beat whom, for how much.
- **CS2 auto-markets** — A cron oracle opens books for upcoming Counter-Strike matches and settles them from real results (PandaScore-backed).
- **Discord-gated, self-custodied** — A Cloudflare Worker verifies your server membership and spends an on-chain invite; your browser generates the key and signs everything itself.

## Quick Start

<details>
<summary>Prerequisites</summary>

- Rust (stable) with the wasm target: `rustup target add wasm32v1-none`
- [just](https://github.com/casey/just): `cargo install just --locked`
- Node.js ≥ 22 for the app and worker

</details>

### Install the node tooling

```bash
cargo install polkadot-omni-node staging-chain-spec-builder --locked
```

### Run the chain

```bash
just dev
# builds the runtime, generates the chain spec, starts a dev node on ws://127.0.0.1:9944
# with instant blocks and the statement store enabled
```

The dev chain seeds the well-known keyring accounts (`alice`…`ferdie`) as
founding crew, so you can play immediately.

### Run the clubhouse

```bash
cd app && npm install && npm run dev
# open http://localhost:5173 — your browser key is generated on first visit
```

Open it in two browsers (or one normal + one private window) to try a call:
both join voice in `#general` and the mesh connects peer-to-peer.

### Run the Discord gate (optional in dev)

```bash
cd worker && npm install && npm run dev
# see worker/README.md for Discord application setup and secrets
```

## Usage

| Tab | What you do there |
|-----|-------------------|
| **den** | Hang out: text channels, voice, video, screen share, watch parties with inline betting. |
| **wall** | Pay, post, react. The crown holder pins. |
| **dares** | Post a bounty, accept one, submit proof, vote on disputes, report chickens. |
| **duels** | Challenge a member, commit your move, reveal, collect. Claim timeouts on cowards. |
| **book** | Open a market on anything, back an outcome, watch the implied odds move. The oracle calls it. |
| **ledger** | Season standings, the crown, the hall of fame. |
| **vault** | Your address, balance, and recovery words. Back them up. |

<div align="center">
  <img src="assets/screenshots/den-general.png" alt="Den text channel with replies, reactions and online member list" width="48%">
  &nbsp;
  <img src="assets/screenshots/ledger.png" alt="The ledger: crown holder, season standings, win/loss record from chain state" width="48%">
  <br>
  <img src="assets/screenshots/book.png" alt="The book: live parimutuel market with pool bars and implied odds" width="48%">
  &nbsp;
  <img src="assets/screenshots/wall.png" alt="The wall: burned-fee permanent posts with reactions, pinned by the crown" width="48%">
</div>

New friends join in three steps: open the app → **verify via Discord** (the
worker checks server membership, sends the on-chain invite, and drips 50
BRAGGOT for fees) → pick a nickname. Membership writes their statement-store
allowance, so being crew *is* chat-and-call access.

## How It Works

arena is a [polkadot-sdk](https://github.com/paritytech/polkadot-sdk) runtime
(no custom node — `polkadot-omni-node` runs it) with six hand-written FRAME
pallets wired through small traits: `crew` answers "is this person one of us",
`seasons` collects points from every game and crowns a champion, and `wall`,
`duels`, `dares`, and `book` are the games. Stakes and bounties use native
holds; duel fairness is a `blake2_256(duel_id ‖ player ‖ move ‖ salt)`
commit-reveal; book settlement routes losing stakes through a pallet escrow so
payouts stay O(bets).

The den runs on the node's **statement store** — the same off-chain,
chain-scoped gossip network the Polkadot app uses for its calls and chat.
Joining the crew writes your allowance to the store's well-known storage key,
after which your browser signs statements directly: chat messages (48-hour
TTL, history replays to new subscribers), call presence (channel-replacement
statements), and WebRTC offer/answer/ICE for the call mesh. Media never
touches a server — it's standard peer-to-peer DTLS-SRTP.

| Piece | Path | What it is |
|-------|------|------------|
| Runtime + pallets | `runtime/`, `pallets/` | The chain itself (token BRAGGOT, 12 decimals) |
| Clubhouse | `app/` | React + PAPI v2 web app, in-browser sr25519 signer, statement-store protocol client, WebRTC mesh |
| Gatekeeper | `worker/` | Cloudflare Worker: Discord OAuth → `crew.invite` + gas drip |
| Deployment guide | `docs/paseo-runbook.md` | Para ID, deposits (~1,400 PAS, refundable), coretime, collator, telemetry |

## Roadmap

- [x] Runtime + six game pallets, exercised live on a dev node
- [x] Clubhouse app + Discord gatekeeper, validated against the chain
- [x] The den: channels, DMs, replies/reactions/mentions, presence, calls + screen share over the chain's statement store
- [x] On-chain chronicle: who won what, straight from state
- [x] CS2 oracle (set `PANDASCORE_TOKEN` + KV binding to activate)
- [ ] TURN relay for hostile NATs (coturn on the collator box)
- [ ] Zombienet run against a local relay; pallet unit tests
- [ ] Polkadot app integration: arena as a sandboxed product with sponsored statement slots (People-chain store)
- [ ] pallet-revive + precompiles: Solidity side-bet bots over verified game data
- [ ] Paseo deployment (see the [runbook](./docs/paseo-runbook.md))

## Contributing

It's a friends chain — fork it and make your own. If you find a bug in the
pallets or the statement protocol client, an issue or PR is welcome. Build
checks: `just check`, tests: `just test`.

## License

[MIT-0](./LICENSE). The runtime scaffold derives from the
[polkadot-sdk-parachain-template](https://github.com/paritytech/polkadot-sdk-parachain-template).
