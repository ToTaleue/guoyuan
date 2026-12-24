"""Read and validate immutable WebSocket recording scenarios."""

import hashlib
import json
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import cached_property
from pathlib import Path
from typing import Any

STREAM_KINDS = {"market": "market", "news": "news"}


def timestamp(value: str) -> datetime:
    if not isinstance(value, str):
        raise TypeError("expected an ISO 8601 timestamp")
    parsed = datetime.fromisoformat(value)
    if parsed.utcoffset() is None:
        raise ValueError("timestamp must include a timezone")
    return parsed.astimezone(UTC)


def required_text(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError("expected non-empty text")
    return value


def invalid_constant(value: str) -> None:
    raise ValueError(f"invalid JSON constant {value}")


def read_json(text: str) -> Any:
    return json.loads(text, parse_constant=invalid_constant)


@dataclass(frozen=True)
class RecordedMessage:
    stream: str
    source: str
    file: str
    sha256: str
    line: int
    received_at: datetime
    record: dict


@dataclass(frozen=True)
class Scenario:
    scenario_id: str
    assets: tuple[str, ...]
    messages: tuple[RecordedMessage, ...]
    asset_map: dict[str, str] = field(default_factory=dict)

    @cached_property
    def streams(self) -> frozenset[str]:
        return frozenset(message.stream for message in self.messages)

    @cached_property
    def sources(self) -> tuple[str, ...]:
        return tuple(sorted({message.source for message in self.messages}))

    @cached_property
    def duration(self) -> float:
        return self.offset(len(self.messages) - 1)

    def offset(self, index: int) -> float:
        return (self.messages[index].received_at - self.messages[0].received_at).total_seconds()

    def summary(self) -> dict:
        return {
            "scenario_id": self.scenario_id,
            "assets": list(self.assets),
            "streams": sorted(self.streams),
            "sources": list(self.sources),
            "received_from": self.messages[0].received_at.isoformat(),
            "received_to": self.messages[-1].received_at.isoformat(),
            "total_records": len(self.messages),
            "duration_seconds": self.duration,
        }


def load_file(directory: Path, entry: dict) -> list[RecordedMessage]:
    stream = entry["stream"]
    if stream not in STREAM_KINDS:
        raise ValueError(f"unknown stream {stream!r}")
    source = required_text(entry["source"])
    filename = required_text(entry["file"])
    relative = Path(filename)
    path = (directory / relative).resolve()
    if relative.is_absolute() or not path.is_relative_to(directory) or path.suffix != ".jsonl":
        raise ValueError("recording must be a JSONL file inside its scenario directory")
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != entry["sha256"]:
        raise ValueError(f"{filename}: SHA-256 mismatch")
    messages = []
    for line_number, line in enumerate(data.splitlines(), 1):
        try:
            record = read_json(line.decode("utf-8"))
            if not isinstance(record, dict) or record.get("kind") != STREAM_KINDS[stream]:
                raise ValueError(f"expected {STREAM_KINDS[stream]} business record")
            if not isinstance(record.get("payload"), dict):
                raise TypeError("payload must be a JSON object")
            received_at = timestamp(record["received_at"])
        except (TypeError, ValueError, KeyError) as exc:
            raise ValueError(f"{filename}:{line_number}: {exc}") from exc
        messages.append(RecordedMessage(stream, source, filename, digest, line_number, received_at, record))
    if type(entry["record_count"]) is not int or entry["record_count"] != len(messages) or not messages:
        raise ValueError(f"{filename}: record_count mismatch or empty recording")
    return messages


def load_scenario(manifest_path: Path) -> Scenario:
    try:
        manifest = read_json(manifest_path.read_text(encoding="utf-8"))
        if type(manifest["format_version"]) is not int or manifest["format_version"] != 1:
            raise ValueError("unsupported format_version")
        scenario_id = required_text(manifest["scenario_id"])
        if scenario_id != manifest_path.parent.name:
            raise ValueError("scenario_id must match its directory name")
        assets = manifest["assets"]
        if not isinstance(assets, list) or not assets:
            raise ValueError("assets must be a non-empty list")
        asset_map = manifest.get("asset_map", {})
        if not isinstance(asset_map, dict) or any(
                not isinstance(symbol, str) or not symbol.strip() or
                not isinstance(asset_id, str) or not asset_id.strip()
                for symbol, asset_id in asset_map.items()):
            raise ValueError("asset_map must map symbols to non-empty string IDs")
        files = manifest["files"]
        if not isinstance(files, list) or not files:
            raise ValueError("files must be a non-empty list")
        messages = []
        seen_files = set()
        directory = manifest_path.parent.resolve()
        for entry in files:
            path = (directory / entry["file"]).resolve()
            if path in seen_files:
                raise ValueError("duplicate recording file")
            seen_files.add(path)
            messages.extend(load_file(directory, entry))
        # Python's stable sort preserves manifest file order and line order for equal timestamps.
        messages.sort(key=lambda message: message.received_at)
        if (timestamp(manifest["received_from"]) != messages[0].received_at
                or timestamp(manifest["received_to"]) != messages[-1].received_at):
            raise ValueError("manifest time range differs from the recording")
        return Scenario(scenario_id, tuple(required_text(asset) for asset in assets), tuple(messages),
                         {symbol: asset_id for symbol, asset_id in asset_map.items()})
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
        raise ValueError(f"{manifest_path}: {exc}") from exc


def load_scenarios(root: Path) -> dict[str, Scenario]:
    if root.exists() and not root.is_dir():
        raise ValueError(f"recordings directory is not a directory: {root}")
    scenarios = {}
    for path in sorted(root.glob("*/manifest.json")):
        scenario = load_scenario(path)
        scenarios[scenario.scenario_id] = scenario
    return scenarios
