#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["aiohttp==3.13.3"]
# ///
"""Consume normalized replay events and append the local Collector JSONL output."""

import argparse
import asyncio
import json
from pathlib import Path

import aiohttp


async def consume(session: aiohttp.ClientSession, base_url: str, stream: str, output, lock: asyncio.Lock) -> None:
    async with session.ws_connect(f"{base_url.rstrip('/')}/ws/{stream}") as websocket:
        async for message in websocket:
            if message.type != aiohttp.WSMsgType.TEXT:
                if message.type in {aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR}:
                    return
                continue
            envelope = json.loads(message.data)
            if envelope.get("type") != "record":
                continue
            event = envelope.get("value")
            if not isinstance(event, dict) or envelope.get("topic") not in {"market.kline", "news.received"}:
                raise ValueError("replay server returned an invalid normalized event")
            line = json.dumps({"topic": envelope["topic"], "key": envelope["key"], "value": event},
                              ensure_ascii=False, separators=(",", ":"))
            async with lock:
                output.write(line + "\n")
                output.flush()
            await websocket.send_json({"type": "ack", "replay_id": envelope["replay_id"],
                                       "sequence": envelope["sequence"]})


async def run(args: argparse.Namespace) -> None:
    args.output.parent.mkdir(parents=True, exist_ok=True)
    timeout = aiohttp.ClientTimeout(total=None)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        with args.output.open("a", encoding="utf-8") as output:
            lock = asyncio.Lock()
            await asyncio.gather(*(consume(session, args.server, stream, output, lock)
                                   for stream in ("market", "news")))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="http://127.0.0.1:18086", help="Replay server HTTP base URL")
    parser.add_argument("--output", type=Path, default=Path("cleaned-data/replay-events/events.jsonl"))
    args = parser.parse_args()
    asyncio.run(run(args))


if __name__ == "__main__":
    main()
