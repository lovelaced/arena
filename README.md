# arena ⚔️👑

A parachain for the crew. Trash-talk carved into state forever, dares with
BRAGGOT bounties, provably-fair duels, and a monthly crown with real on-chain
power. Built on polkadot-sdk `2604.2.0`, run by `polkadot-omni-node`, headed
for **Paseo**.

> If it isn't on the chain, it didn't happen.

## What's in the box

| Piece | What it does |
|---|---|
| `runtime/` | The arena runtime: crew (invite-only roster + statement-store allowances), wall (burn-to-post + reactions), duels (commit-reveal RPS/coinflip with held stakes), dares (held bounties, crew-vote disputes, chicken records), seasons (cross-game points, crown, chain motto) + pallet-nfts + pallet-statement |
| `app/` | The clubhouse web app: in-browser sr25519 key, PAPI v2, host-aware (Polkadot Desktop/Mobile/dotli), betting-parlor chalkboard aesthetic |
| `worker/` | `arena-gatekeeper`: Cloudflare Worker — Discord OAuth (crew server membership) → on-chain `crew.invite` + BRAGGOT drip |
| `docs/paseo-runbook.md` | Source-verified Paseo deployment: para ID, deposits (~1,400 PAS), coretime, collator, telemetry |
| `justfile` | `just dev` and friends |

## Quickstart (local)

```bash
# prerequisites: rust + wasm32v1-none target, and:
cargo install polkadot-omni-node staging-chain-spec-builder --locked

just dev                       # builds runtime, makes chain spec, runs dev node (instant blocks)
cd app && npm i && npm run dev # the clubhouse, on http://localhost:5173
cd worker && npm i && npm run dev # the Discord gate (see worker/README.md)
```

Dev chain ships with the well-known keyring accounts as founding crew
(`alice`…`ferdie` + stashes). Statement store is on
(`--enable-statement-store`); every member gets gossip rights automatically.

## The games

- **The Wall** — 5 BRAGGOT, burned. 280 bytes. Forever. Reactions award the
  author points; the crown holder pins one post.
- **Dares** — bounty goes on hold; whoever accepts has a deadline to deliver
  proof (text, link, or Bulletin CID). Creator confirms — or rejects and the
  crew votes. Missing your deadline puts a `ChickenedOut` event on your
  permanent record.
- **Duels** — RPS or coin flip. Both stakes held; moves are
  `blake2_256(duel_id ‖ who ‖ move ‖ salt)` commitments, so nobody moves
  second. Stalling forfeits your stake.
- **Seasons** — every win feeds the ledger. Each month the top scorer is
  crowned: the crown sets the chain motto and pins the wall. Ties crown nobody.
  Hall of fame is permanent.

## Identity & membership

Discord-gated, self-custodied: the worker proves you're in the crew's server
and spends an on-chain invite; your browser generates the key and signs
`crew.join(nickname)` itself. Membership writes your statement-store allowance
to the well-known `:statement_allowance:` key — being crew *is* chat access.

## Status

- [x] Runtime builds & runs (omni-node dev), all game flows exercised live
- [x] Web app + gatekeeper worker, chain paths validated against the dev node
- [ ] Zombienet run against a local relay
- [ ] Pallet unit tests
- [ ] Official rails: chat on the main statement store, dare proofs on Bulletin, People-chain identity
- [ ] v1.5: pallet-revive + precompiles (Solidity side-bet bots over verified game data)
- [ ] Paseo: reserve para ID, register, coretime, collator (see the runbook)
