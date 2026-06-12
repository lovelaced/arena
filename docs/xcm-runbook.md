# BRAGGOT goes interchain — Asset Hub runbook (Paseo)

The runtime is XCM-ready: `xcm_config.rs` now carries a second asset adapter
matching `SelfLocation` (= `Here`), so native BRAGGOT can be withdrawn,
reserve-transferred, and received over XCM. From any sibling, BRAGGOT's asset
id is `(parents: 1, Parachain(<ARENA_ID>))`.

Everything below happens after arena is live on Paseo (see
`paseo-runbook.md`). `<ARENA_ID>` = our para id, `<AH>` = Asset Hub Paseo
(para 1000 classic / 1500 "Next" — confirm which network you target).

## 0. HRMP channels (one-time)

Paseo: open `arena ↔ Asset Hub` both ways — easiest via the
`paseo-network/support` repo issue (the team batches
`hrmp.forceOpenHrmpChannel` via root). Mainnet equivalent:
`hrmp.establish_channel_with_system` from the para's origin.

## 1. Fund arena's sovereign account on AH

The sovereign account of a sibling para on AH derives from
`(b"sibl", para_id)`:

```ts
// account = blake2? no — truncating encode: b"sibl" ++ u32-le ++ zero-pad to 32
const sov = u8aConcat(stringToU8a("sibl"), u32le(ARENA_ID)).padEnd(32, 0)
```

Teleport/transfer ~5 PAS-units of AH's fee asset to it (covers fees +
deposits for the steps below).

## 2. Create BRAGGOT as a foreign asset on AH

`foreignAssets.create` on AH requires the asset's *own consensus origin* —
i.e. the call must arrive as an XCM `Transact` from arena. From arena root
(sudo → `polkadotXcm.send`):

```
dest: (1, Parachain(<AH>))
message: [
  WithdrawAsset((1, Here) fee from sovereign), BuyExecution,
  Transact(origin_kind: Xcm, call: foreignAssets.create(
    id: (1, Parachain(<ARENA_ID>)),
    admin: <arena sovereign account on AH>,
    min_balance: 1_000_000_000  // 0.001 BRAGGOT
  ))
]
```

Then (same pattern) `foreignAssets.setMetadata(id, "BRAGGOT", "BRAG", 12)`.

## 3. Move BRAGGOT over

From any arena account in the app or PJS:

```
polkadotXcm.transferAssets(
  dest: (1, Parachain(<AH>)),
  beneficiary: (0, AccountId32(<you>)),
  assets: [((0, Here), <amount>)],   // reanchors to (1, Parachain(ARENA)) on AH
  fee_asset_item: 0
)
```

Arena is the reserve: outbound mints into AH as the foreign asset, backed by
the sovereign-held balance here.

## 4. A price chart for trash-talk

On AH (any funded account):

```
assetConversion.createPool(native_on_ah, (1, Parachain(<ARENA_ID>)))
assetConversion.addLiquidity(..., amounts you and the crew seed ...)
```

BRAGGOT now has an on-chain price, visible in wallets and DEX UIs. Losing a
duel has an exchange rate.

## 5. Trophies to Asset Hub (follow-up)

Loot trophies are `pallet-nfts` items (collection 0, owned by the loot
pallet). XCM transfer of NFTs needs a `NonFungiblesAdapter` in our
`xcm_config` plus a foreign-collection registration on AH — scoped as a
follow-up; the fungible path above is live in the runtime today.

## Local rehearsal

`polkadot` (relay) is installed; a zombienet with `paseo-local` +
asset-hub + arena rehearses all of this before touching the real testnet —
see task #5.
