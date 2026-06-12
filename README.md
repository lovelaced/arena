<div align="center">

# arena ⚔️👑

*Your friend group's own Polkadot parachain: permanent trash-talk, dares with bounties, provably fair duels, and a betting book — settled in BRAGGOT, remembered forever.*

[![License: MIT-0](https://img.shields.io/badge/license-MIT--0-blue?style=flat-square)](./LICENSE)
[![Polkadot SDK](https://img.shields.io/badge/polkadot--sdk-2604.2.0-E6007A?style=flat-square&logo=polkadot)](https://github.com/paritytech/polkadot-sdk)
[![Runs on](https://img.shields.io/badge/runs%20on-polkadot--omni--node-green?style=flat-square)](https://crates.io/crates/polkadot-omni-node)
[![Status](https://img.shields.io/badge/status-paseo--bound-d4a23c?style=flat-square)](./docs/paseo-runbook.md)

<!-- TODO: Hero screenshot — the app's Wall tab with real posts + the masthead.
     Capture with Xnapper at ~1400px, save to assets/screenshots/clubhouse-wall.png -->

> If it isn't on the chain, it didn't happen.

</div>

---

arena is a real parachain for a small crew of friends. Every bet, dare, and
loss lives in PVF-validated state on Polkadot's testnet — which means when your
friend claims they never lost that coinflip, you pull up the block. Membership
is gated by your Discord server; keys live in each member's browser; nobody
runs a wallet extension or reads a seed-phrase lecture.

## Features

- **The Wall** — Burn 5 BRAGGOT to carve a message into chain state forever. Reactions score points; the reigning champion pins the best burn.
- **Dares with bounties** — Lock a bounty on a dare. Deliver proof before the deadline or get a `ChickenedOut` event on your permanent record. Disputes go to a crew vote.
- **Provably fair duels** — Rock-paper-scissors and coin flips with stakes held on-chain. Commit-reveal hashing means nobody moves second; stalling forfeits your stake.
- **The book** — Parimutuel betting on real-world events (Counter-Strike finals, election nights, the weather). No house, no odds-maker: losers' pools split among winners pro-rata.
- **Seasons & the crown** — Every win feeds a monthly leaderboard. The champion gets actual on-chain power: set the chain's motto, pin the wall.
- **Discord-gated, self-custodied** — A Cloudflare Worker checks you're in the crew's server and spends an on-chain invite. Your browser generates the key and signs everything itself.
- **Built-in gossip network** — Crew membership grants statement-store access automatically: chain-scoped pub/sub for chat and game signaling, no extra infrastructure.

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

### Run the Discord gate (optional in dev)

```bash
cd worker && npm install && npm run dev
# see worker/README.md for Discord application setup and secrets
```

## Usage

Open the clubhouse and pick a fight:

| Tab | What you do there |
|-----|-------------------|
| **wall** | Pay, post, react. The crown holder pins. |
| **dares** | Post a bounty, accept one, submit proof, vote on disputes, report chickens. |
| **duels** | Challenge a member, commit your move, reveal, collect. Claim timeouts on cowards. |
| **book** | Open a market on anything, back an outcome, watch the implied odds move. The oracle calls it. |
| **ledger** | The season standings, the crown, the hall of fame. |
| **vault** | Your address, balance, and recovery words. Back them up. |

<!-- TODO: Two-up screenshots: assets/screenshots/book-market.png (a live market
     with pool bars) and assets/screenshots/duel-commit.png (commit phase) -->

New friends join in three steps: open the app → **verify via Discord** (the
worker checks server membership, sends the on-chain invite, and drips 50
BRAGGOT for fees) → pick a nickname. Membership also writes their
statement-store allowance, so being crew *is* chat access.

## How It Works

arena is a [polkadot-sdk](https://github.com/paritytech/polkadot-sdk) runtime
(no custom node — `polkadot-omni-node` runs it) with five hand-written FRAME
pallets wired through small traits: `crew` answers "is this person one of us",
`seasons` collects points from every game and crowns a champion, and `wall`,
`duels`, `dares`, and `book` are the games. Stakes and bounties use native
holds, duel fairness is a `blake2_256(duel_id ‖ player ‖ move ‖ salt)`
commit-reveal, and book settlement routes losing stakes through a pallet escrow
so payouts stay O(bets).

| Piece | Path | What it is |
|-------|------|------------|
| Runtime + pallets | `runtime/`, `pallets/` | The chain itself (token BRAGGOT, 12 decimals) |
| Clubhouse | `app/` | React + PAPI v2 web app, in-browser sr25519 signer, host-aware for Polkadot Desktop/Mobile |
| Gatekeeper | `worker/` | Cloudflare Worker: Discord OAuth → `crew.invite` + gas drip |
| Deployment guide | `docs/paseo-runbook.md` | Para ID, deposits (~1,400 PAS, refundable), coretime, collator, telemetry |

## Roadmap

- [x] Runtime + all five game pallets, exercised live on a dev node
- [x] Clubhouse app + Discord gatekeeper, validated against the chain
- [ ] Zombienet run against a local relay
- [ ] Pallet unit tests
- [ ] Official-rails integration: People-chain statement store via Polkadot app product sponsorship, Bulletin storage for dare proofs
- [ ] Esports oracle automation (auto-settle Counter-Strike markets)
- [ ] pallet-revive + precompiles: Solidity side-bet bots over verified game data
- [ ] Paseo deployment (see the [runbook](./docs/paseo-runbook.md))

## Contributing

It's a friends chain — fork it and make your own. If you find a bug in the
pallets, an issue or PR is welcome. Build checks: `just check`, tests:
`just test`.

## License

[MIT-0](./LICENSE). The runtime scaffold derives from the
[polkadot-sdk-parachain-template](https://github.com/paritytech/polkadot-sdk-parachain-template).
