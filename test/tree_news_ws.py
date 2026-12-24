#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["python-dotenv==1.2.4", "websocket-client==1.9.2"]
# ///

import argparse
import base64
import json
import logging
import os
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from time import monotonic, sleep

import websocket
from dotenv import load_dotenv

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "data-pipelines/collectors"))
from tree_news_logging import LOG_DIR, configure_logging

logger = logging.getLogger("tree_news.receiver")


WS_URL = "wss://news.treeofalpha.com/ws"
DEFAULT_OUTPUT = Path(__file__).resolve().with_suffix(".jsonl")


def parse_message(message: str | bytes, api_key: str) -> dict:
    if isinstance(message, bytes):
        try:
            message = message.decode("utf-8")
        except UnicodeDecodeError:
            sanitized = message.replace(api_key.encode("utf-8"), b"[redacted]")
            return {
                "kind": "binary",
                "payload_base64": base64.b64encode(sanitized).decode("ascii"),
            }

    try:
        payload = json.loads(message)
    except (ValueError, RecursionError):
        return {"kind": "text", "payload": message}

    if isinstance(payload, dict) and type(payload.get("time")) is int:
        if isinstance(payload.get("_id"), str) and any(isinstance(payload.get(key), str) for key in ("title", "body")):
            source = payload.get("source")
            if not isinstance(source, str) or not source:
                info = payload.get("info")
                source = "Twitter" if isinstance(info, dict) and info.get("twitterId") else None
            return {"kind": "news", "source": source, "payload": payload}
        if "user" in payload:
            return {"kind": "login", "payload": payload}

    return {"kind": "unknown", "payload": payload}


def format_message(message: str | bytes, api_key: str) -> str:
    received_at = {"received_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds")}
    record = parse_message(message, api_key)
    try:
        line = json.dumps({**received_at, **record}, ensure_ascii=False, allow_nan=False)
    except (ValueError, RecursionError):
        text = message.decode("utf-8") if isinstance(message, bytes) else message
        line = json.dumps({**received_at, "kind": "text", "payload": text}, ensure_ascii=False)

    escaped_key = json.dumps(api_key, ensure_ascii=False)[1:-1]
    return line.replace(escaped_key, "[redacted]").encode("utf-8", "backslashreplace").decode("utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="接收、解析并保存 Tree News WebSocket 消息。")
    parser.add_argument(
        "-o", "--output", type=Path, default=DEFAULT_OUTPUT,
        help=f"JSONL 输出路径（默认 {DEFAULT_OUTPUT}）",
    )
    parser.add_argument("--reconnect", action="store_true", help="断开后等待并重新连接。")
    parser.add_argument("--log-file", type=Path, default=LOG_DIR / "receiver.log", help="运行日志文件。")
    args = parser.parse_args()
    configure_logging(logger, args.log_file)
    counts = Counter()
    started = monotonic()
    logger.info("receiver_start output=%s reconnect=%s", args.output.resolve(), args.reconnect)

    load_dotenv(Path(__file__).resolve().parents[1] / ".env", interpolate=False)
    api_key = os.environ.get("TREE_API_KEY", "").strip()
    if not api_key:
        logger.error("missing_tree_api_key")
        return 1

    interrupted = False
    write_failed = False

    def on_open(ws):
        ws.send(f"login, {api_key}")
        counts["connections"] += 1
        logger.info("connected login_sent connections=%d", counts["connections"])

    def on_message(ws, message):
        nonlocal write_failed
        line = format_message(message, api_key)
        try:
            output.write(line + "\n")
            output.flush()
        except OSError as error:
            write_failed = True
            logger.error("capture_write_failed error_type=%s errno=%s", type(error).__name__, error.errno)
            ws.close()
            return
        record = json.loads(line)
        kind = record["kind"]
        size = len(message.encode("utf-8", "backslashreplace")) if isinstance(message, str) else len(message)
        counts["frames"] += 1
        counts["bytes"] += size
        counts[kind] += 1
        if kind == "news":
            payload = record["payload"]
            logger.info("news_received event_id=%r source_time_ms=%s received_at=%s bytes=%d",
                        payload["_id"], payload["time"], record["received_at"], size)
        else:
            logger.info("frame_received kind=%s bytes=%d", kind, size)
        print(line, flush=True)

    def on_error(_ws, error):
        nonlocal interrupted
        if isinstance(error, KeyboardInterrupt):
            interrupted = True
            return
        if getattr(error, "status_code", None) == 1000:
            return
        counts["errors"] += 1
        logger.warning("websocket_error error_type=%s status=%s", type(error).__name__,
                       getattr(error, "status_code", None))

    def on_close(_ws, status_code, _message):
        logger.info("disconnected status=%s counts=%s", status_code, dict(counts))

    def on_pong(_ws, _message):
        logger.info("heartbeat counts=%s", dict(counts))

    try:
        with args.output.open("a", encoding="utf-8") as output:
            while True:
                counts["attempts"] += 1
                logger.info("connecting attempt=%d", counts["attempts"])
                ws = websocket.WebSocketApp(
                    WS_URL, on_open=on_open, on_message=on_message,
                    on_error=on_error, on_close=on_close, on_pong=on_pong,
                )
                failed = ws.run_forever(ping_interval=30, ping_timeout=10)
                if not args.reconnect or interrupted or write_failed:
                    break
                logger.info("reconnect_scheduled delay_seconds=5")
                sleep(5)
    except KeyboardInterrupt:
        return 130
    except OSError as error:
        logger.error("capture_failed error_type=%s errno=%s", type(error).__name__, error.errno)
        return 1
    finally:
        logger.info("receiver_stop elapsed_seconds=%.3f counts=%s", monotonic() - started, dict(counts))
    return 130 if interrupted else int(failed or write_failed)


if __name__ == "__main__":
    raise SystemExit(main())
