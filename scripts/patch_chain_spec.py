#!/usr/bin/env python3
"""Patch chain-spec-builder output with arena chain identity & token properties."""
import json
import sys

path, chain_id = sys.argv[1], sys.argv[2]
spec = json.load(open(path))
spec["name"] = "arena"
spec["id"] = chain_id
spec["properties"] = {"tokenSymbol": "BRAGGOT", "tokenDecimals": 12, "ss58Format": 42}
json.dump(spec, open(path, "w"), indent=2)
print(f"patched {path}: name=arena id={chain_id} BRAGGOT/12")
