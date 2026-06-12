# arena — recipes (patterns borrowed from polkadot-bulletin-chain)

wasm := "target/release/wbuild/arena-runtime/arena_runtime.compact.compressed.wasm"

# Build the runtime (release)
build:
	cargo build --release -p arena-runtime

# Build the runtime for an on-chain release (metadata hash enabled)
build-release:
	cargo build --profile production -p arena-runtime --features on-chain-release-build

# Generate the dev chain spec (BRAGGOT properties patched in)
chain-spec: build
	chain-spec-builder -c dev_chain_spec.json create --relay-chain paseo-local --para-id 1000 \
		-r {{wasm}} named-preset development
	python3 scripts/patch_chain_spec.py dev_chain_spec.json arena_dev

# Run a single dev node (instant blocks, statement store on, state wiped on exit)
dev: chain-spec
	polkadot-omni-node --chain dev_chain_spec.json --dev --dev-block-time 1000 \
		--enable-statement-store --rpc-port 9944

# Check everything compiles, including tests
check:
	SKIP_WASM_BUILD=1 cargo check --workspace --all-targets

# Run pallet unit tests
test:
	SKIP_WASM_BUILD=1 cargo test --workspace

# Open Polkadot.js Apps against the local dev node
apps:
	open "https://polkadot.js.org/apps/?rpc=ws%3A%2F%2F127.0.0.1%3A9944"
