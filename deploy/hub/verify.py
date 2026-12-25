"""Run inside the dedicated feature network before exposing the workbench."""

import json
import os
from pathlib import Path

from start import load, require, wait_for_replay
from accept_features import verify


def main():
    precomputed = os.getenv("GUOYUAN_PRECOMPUTED_FEATURES") == "true"
    if precomputed:
        identity = load(Path("/result/manifest.json"))
        expected_rows = identity["expected_feature_rows"]
    else:
        root = Path("/prepared")
        expected = load(root / "replay" / "input.json")
        manifest = load(root / "daily" / "manifest.json")
        states = manifest["files"]["ads_market_regime.parquet"]["rows"]
        wait_for_replay(None, expected, states, internal=True)
        expected_rows = expected["rows"]
    result = verify(
        None,
        os.environ["GUOYUAN_AUTH_ADMIN_USERNAME"],
        os.environ["GUOYUAN_AUTH_ADMIN_PASSWORD"],
        require_research=True,
        internal=True,
        precomputed=precomputed,
    )
    require(result["rows"] == expected_rows, "Incorrect integrated snapshot")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
