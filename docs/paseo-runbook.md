# arena → Paseo deployment runbook

Every constant below was read from `paseo-network/runtimes` source (June 2026),
not from docs. Re-verify against chain state at deploy time (Polkadot.js Apps →
Chain state → Constants).

## Cost summary (all refundable deposits, all faucet money)

| Item | Amount |
|---|---|
| `registrar.paraDeposit` | **100 PAS** |
| `registrar.dataDepositPerByte` | `deposit(0,1)` = 10,000,000 plancks ≈ **0.001 PAS/byte** |
| Validation code (current build: ~1.17 MB compressed wasm) | ≈ **1,170 PAS** |
| Genesis head (few hundred bytes) | ≈ negligible |
| Relay existential deposit | 1 PAS |
| **Total to have on hand** | **~1,400 PAS** |

PAS: https://faucet.polkadot.io (per-day drip). For a chunk this size, open an
issue at `github.com/paseo-network/support` — the team makes parachain-sized
grants; same repo handles bulk coretime requests.

## 0. Prep a real genesis preset (one-time code change)

The `development`/`local-testnet` presets use Alice/Bob. Before mainnet-ish
deployment add a `paseo` preset to `runtime/src/genesis_config_presets.rs`:

- collator invulnerables: your collator's account + its Aura (sr25519) public key
- session keys for that collator
- `sudo.key`: your account (you hold root on arena)
- crew founders: the real crew's accounts + nicknames
- balances: endow crew accounts + the collator account

Generate the collator identity on the collator box:

```bash
polkadot-omni-node key generate --scheme sr25519   # collator account & aura key
```

## 1. Build release artifacts

```bash
just build-release
chain-spec-builder -c arena-paseo.json create --relay-chain paseo --para-id <PARA_ID> \
    -r target/production/wbuild/arena-runtime/arena_runtime.compact.compressed.wasm \
    named-preset paseo
python3 scripts/patch_chain_spec.py arena-paseo.json arena
# raw storage variant — this is what the collator runs and what genesis head derives from
chain-spec-builder -c arena-paseo.raw.json create --relay-chain paseo --para-id <PARA_ID> --raw-storage \
    -r target/production/wbuild/arena-runtime/arena_runtime.compact.compressed.wasm \
    named-preset paseo
```

(Do step 2 first to learn `<PARA_ID>`, then come back.)

## 2. Reserve the para ID (Paseo relay chain)

Polkadot.js Apps → connect a **Paseo relay** RPC → Network → Parachains →
Parathreads → **+ ParaId** (`registrar.reserve`). Reserves the next free ID
(≥ 2000 range) and locks the 100 PAS deposit. Note the ID.

## 3. Export genesis artifacts

```bash
polkadot-omni-node export-genesis-head --chain arena-paseo.raw.json > genesis-head.hex
# validation code IS the compressed runtime wasm:
cp target/production/wbuild/arena-runtime/arena_runtime.compact.compressed.wasm validation-code.wasm
```

## 4. Register

Apps → Developer → Extrinsics → `registrar.register(id, genesisHead, validationCode)`
from the same account that reserved. This locks the per-byte deposit.
Then wait for **PVF pre-checking**: validators vote on the wasm for ~1–2
sessions (Paseo sessions = 1 hour). Watch Network → Parachains until the para
shows as onboarded (parathread).

## 5. Coretime

Two options:

- **On-demand (start here):** relay → `onDemand.placeOrderAllowDeath(maxAmount, paraId)`.
  Each order schedules one block for the para. Spot price on an idle testnet is
  minimal; set `maxAmount` ~0.1 PAS. The collator must be running and connected
  before you place the order. Script it per-block, or place manually whenever
  the crew plays.
- **Bulk core:** open an issue on `paseo-network/support` requesting a core for
  the para ID (coretime chain = para 1005, `broker` pallet; the Paseo team
  assigns via root). Always-on 6s blocks, no order placement needed.

## 6. Run the collator

One collator is fine: relay validators provide security; a single box is only
a liveness risk.

```bash
polkadot-omni-node key insert --base-path /var/lib/arena --chain arena-paseo.raw.json \
    --scheme sr25519 --key-type aura --suri "<collator aura secret>"

polkadot-omni-node \
    --collator \
    --chain arena-paseo.raw.json \
    --base-path /var/lib/arena \
    --enable-statement-store \
    --relay-chain-rpc-urls wss://paseo.rpc.amforc.com wss://rpc.ibp.network/paseo \
    --telemetry-url 'wss://telemetry.polkadot.io/submit/ 0' \
    --rpc-port 9944 --port 30333 \
    --rpc-cors all --rpc-methods safe --unsafe-rpc-external
```

Notes:
- `--relay-chain-rpc-urls` (2+ for failover) avoids syncing a relay full node.
- `--enable-statement-store` gives the crew the chain-scoped gossip network
  (crew membership writes the `:statement_allowance:` keys the store checks).
- For friends' wallets/apps, front the RPC with TLS (nginx/caddy → wss://).

## 7. Show up on dashboards

- **Telemetry**: the `--telemetry-url` flag above → chain appears as **arena**
  on telemetry.polkadot.io.
- **Polkadot.js Apps**: share
  `https://polkadot.js.org/apps/?rpc=wss%3A%2F%2F<your-endpoint>` — works
  instantly. Permanent listing = PR to `polkadot-js/apps`
  (`packages/apps-config/src/endpoints/testingRelayPaseo.ts`).
- **The real dashboard**: the arena product app via Bulletin+DotNS (`arena.dot`)
  so the crew opens it inside Polkadot Android / Desktop / paseo.li.

## 8. Runtime upgrades

Root (sudo) on arena: build new wasm with bumped `spec_version`, then
`sudo(system.applyAuthorizedUpgrade)` flow or `parachainSystem.authorizeUpgrade`
+ `enactAuthorizedUpgrade` with the new wasm. Test against live state first:
`try-runtime on-runtime-upgrade --runtime <wasm> live --uri wss://<rpc>`.
