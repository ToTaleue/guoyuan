"""Run inside the dedicated feature network before exposing the workbench."""

import json
import os
from pathlib import Path

from start import load, require, verify, wait_for_replay


def main():
    root = Path("/prepared")
    expected = load(root / "replay" / "input.json")
    manifest = load(root / "daily" / "manifest.json")
    states = manifest["files"]["ads_market_regime.parquet"]["rows"]
    wait_for_replay(None, expected, states, internal=True)
    result = verify(
        None,
        os.environ["GUOYUAN_AUTH_ADMIN_USERNAME"],
        os.environ["GUOYUAN_AUTH_ADMIN_PASSWORD"],
        require_research=True,
        internal=True,
    )
    require(result["rows"] == expected["rows"], "Incorrect integrated snapshot")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
