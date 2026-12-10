#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["python-dotenv==1.2.4", "websocket-client==1.9.2"]
# ///

import argparse
import base64
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import websocket
from dotenv import load_dotenv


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
        if isinstance(payload.get("_id"), str) and isinstance(payload.get("title"), str):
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
    args = parser.parse_args()

    load_dotenv(Path(__file__).resolve().parents[1] / ".env", interpolate=False)
    api_key = os.environ.get("TREE_API_KEY", "").strip()
    if not api_key:
        print("请在项目根目录的 .env 中设置 TREE_API_KEY。", file=sys.stderr)
        return 1

    interrupted = False
    write_failed = False

    def on_open(ws):
        ws.send(f"login, {api_key}")
        print("已连接到 Tree News WebSocket，等待消息（Ctrl+C 停止）。", file=sys.stderr, flush=True)

    def on_message(ws, message):
        nonlocal write_failed
        line = format_message(message, api_key)
        try:
            output.write(line + "\n")
            output.flush()
        except OSError as error:
            write_failed = True
            print(f"无法写入 JSONL：{error}".replace(api_key, "[redacted]"), file=sys.stderr, flush=True)
            ws.close()
            return
        print(line, flush=True)

    def on_error(_ws, error):
        nonlocal interrupted
        if isinstance(error, KeyboardInterrupt):
            interrupted = True
            return
        if getattr(error, "status_code", None) == 1000:
            return
        print(f"WebSocket 错误：{error}".replace(api_key, "[redacted]"), file=sys.stderr, flush=True)

    def on_close(_ws, status_code, _message):
        status = f"（状态码 {status_code}）" if status_code is not None else ""
        print(f"WebSocket 已断开{status}。", file=sys.stderr, flush=True)

    ws = websocket.WebSocketApp(
        WS_URL,
        on_open=on_open,
        on_message=on_message,
        on_error=on_error,
        on_close=on_close,
    )
    try:
        with args.output.open("a", encoding="utf-8") as output:
            print(f"消息将追加到 {args.output.resolve()}。", file=sys.stderr, flush=True)
            failed = ws.run_forever(ping_interval=30, ping_timeout=10)
    except OSError as error:
        print(f"JSONL 输出失败：{error}".replace(api_key, "[redacted]"), file=sys.stderr, flush=True)
        return 1
    return 130 if interrupted else int(failed or write_failed)


if __name__ == "__main__":
    raise SystemExit(main())
