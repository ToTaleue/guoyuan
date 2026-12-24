#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["aiohttp==3.13.3"]
# ///
"""Local HTTP-controlled WebSocket replay server."""

import argparse
import asyncio
import json
import logging
import math
import os
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from time import monotonic
from uuid import uuid4

from aiohttp import WSMsgType, web
from recordings import STREAM_KINDS, Scenario, load_scenarios

logger = logging.getLogger("replay")
ACTIVE_STATES = {"running", "paused"}
DEFAULT_RECORDINGS = Path(__file__).resolve().parents[2] / "cleaned-data/replay"


def parse_speed(value: object) -> float:
    if type(value) not in (int, float) or not 0.1 <= value <= 1000:
        raise web.HTTPBadRequest(reason="speed must be between 0.1 and 1000")
    return float(value)

def utc_millis(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def event_time(epoch_millis: object) -> str:
    if type(epoch_millis) is not int or not 0 <= epoch_millis < 10**14:
        raise ValueError("event timestamp must be an integer Unix timestamp in milliseconds")
    return utc_millis(datetime.fromtimestamp(epoch_millis / 1000, UTC))


def normalized_event(message, scenario, replay_id: str, sequence: int) -> tuple[str, str, dict]:
    raw = message.record
    payload = raw["payload"]
    received_at = utc_millis(datetime.now(UTC))
    recording = {"scenario_id": scenario.scenario_id, "file": message.file,
                 "sha256": message.sha256, "line": message.line}
    common = {"version": 1, "source": message.source, "recorded_at": utc_millis(message.received_at),
              "received_at": received_at, "replay_id": replay_id, "sequence": sequence,
              "recording": recording}
    if message.stream == "market":
        kline = payload.get("k")
        symbol = payload.get("s")
        if not isinstance(kline, dict) or not isinstance(symbol, str) or not symbol.strip():
            raise ValueError("invalid market kline recording")
        if kline.get("x") is not True:
            raise ValueError("market recording must contain a settled kline")
        asset_id = scenario.asset_map.get(symbol) or payload.get("asset_id")
        if not isinstance(asset_id, str) or not asset_id.strip():
            raise ValueError(f"missing asset_map entry for {symbol}")
        required = ("t", "T", "o", "h", "l", "c", "v", "q", "n")
        if any(key not in kline for key in required):
            raise ValueError("market kline is missing a required field")
        if type(kline["t"]) is not int or type(kline["T"]) is not int or kline["T"] < kline["t"]:
            raise ValueError("invalid market kline window")
        values = {key: kline[key] for key in ("o", "h", "l", "c", "v", "q")}
        if any(not isinstance(value, str) or not value.strip() for value in values.values()):
            raise ValueError("market numeric fields must be decimal strings")
        try:
            decimals = {key: Decimal(value) for key, value in values.items()}
        except InvalidOperation as error:
            raise ValueError("market numeric fields must be finite decimals") from error
        if any(not value.is_finite() for value in decimals.values()):
            raise ValueError("market numeric fields must be finite decimals")
        if any(decimals[key] <= 0 for key in ("o", "h", "l", "c")) or any(decimals[key] < 0 for key in ("v", "q")):
            raise ValueError("market prices must be positive and volumes non-negative")
        if decimals["h"] < max(decimals["o"], decimals["c"]) or decimals["l"] > min(decimals["o"], decimals["c"]):
            raise ValueError("market high and low do not contain open and close")
        if type(kline["n"]) is not int or kline["n"] < 0:
            raise ValueError("market trade count must be a non-negative integer")
        normalized = {"asset_id": asset_id, "wind_code": f"{symbol}.BIN", "symbol": symbol, "market": "spot",
                      "interval": kline.get("i", "1m"), "open_time": event_time(kline["t"]),
                      "close_time": event_time(kline["T"]), **values, "trade_count": kline["n"]}
        topic, key = "market.kline", f"{replay_id}:{asset_id}"
        source_event_id = f"{symbol}:{normalized['interval']}:{kline['t']}"
        value = {**common, "event_type": topic, "event_id": f"{replay_id}:{sequence}",
                 "source_event_id": source_event_id, "event_time": normalized["close_time"],
                 "payload": normalized}
        return topic, key, value
    if message.stream == "news":
        source_event_id = payload.get("_id")
        if not isinstance(source_event_id, str) or not source_event_id.strip():
            raise ValueError("news recording is missing _id")
        title = payload.get("title") if isinstance(payload.get("title"), str) else None
        body = payload.get("body") if isinstance(payload.get("body"), str) else None
        if not (title and title.strip()) and not (body and body.strip()):
            raise ValueError("news recording is missing title and body")
        source = payload.get("source") if isinstance(payload.get("source"), str) else message.source
        images = []
        image = payload.get("image")
        if isinstance(image, str) and image.strip():
            images.append({"source_urls": [image], "status": "pending"})
        asset_ids = payload.get("asset_ids", [])
        if not isinstance(asset_ids, list) or any(not isinstance(value, str) for value in asset_ids):
            raise ValueError("news asset_ids must be a string list")
        normalized = {"source_record_key": f"tree:{source_event_id}", "title": title, "body": body,
                      "publisher": {"key": f"tree:{source}", "name": source, "type": "organization"},
                      "source_url": payload.get("link") if isinstance(payload.get("link"), str) else None,
                      "images": images, "asset_ids": list(dict.fromkeys(asset_ids))}
        topic, key = "news.received", f"{replay_id}:{source_event_id}"
        value = {**common, "event_type": topic, "event_id": f"{replay_id}:{sequence}",
                 "source_event_id": source_event_id, "event_time": event_time(payload.get("time")),
                 "payload": normalized}
        return topic, key, value
    raise ValueError(f"unsupported recording stream {message.stream}")


@dataclass
class Session:
    scenario: Scenario
    speed: float
    replay_id: str
    state: str = "running"
    confirmed: int = 0
    sent: int = 0
    elapsed: float = 0.0
    clock_started: float | None = None
    pause_reason: str | None = None
    error: str | None = None

    def position(self) -> float:
        elapsed = self.elapsed
        if self.clock_started is not None:
            elapsed += (monotonic() - self.clock_started) * self.speed
        return min(elapsed, self.scenario.duration)

    def freeze(self) -> None:
        self.elapsed = self.position()
        self.clock_started = None

    def run_clock(self) -> None:
        self.clock_started = monotonic()
        self.state = "running"
        self.pause_reason = None


@dataclass(frozen=True)
class Pending:
    replay_id: str
    sequence: int
    websocket: web.WebSocketResponse
    deadline: float


class Replay:
    """All state transitions run on the HTTP server's event loop."""

    def __init__(self, scenarios: dict[str, Scenario], ack_timeout: float = 30):
        self.scenarios = scenarios
        self.ack_timeout = ack_timeout
        self.collectors: dict[str, web.WebSocketResponse] = {}
        self.session: Session | None = None
        self.pending: Pending | None = None
        self.events: dict[tuple[str, int], tuple[str, str, dict]] = {}
        self.changed = asyncio.Event()

    def ready(self, scenario: Scenario) -> bool:
        return scenario.streams <= self.collectors.keys()

    def status(self) -> dict:
        session = self.session
        return {
            "state": session.state if session else "idle",
            "replay_id": session.replay_id if session else None,
            "scenario_id": session.scenario.scenario_id if session else None,
            "speed": session.speed if session else None,
            "sent_records": session.sent if session else 0,
            "confirmed_records": session.confirmed if session else 0,
            "total_records": len(session.scenario.messages) if session else 0,
            "position_seconds": session.position() if session else 0,
            "duration_seconds": session.scenario.duration if session else 0,
            "current_received_at": (
                session.scenario.messages[session.confirmed - 1].received_at.isoformat()
                if session and session.confirmed else None
            ),
            "pause_reason": session.pause_reason if session else None,
            "error": session.error if session else None,
            "collectors": {stream: stream in self.collectors for stream in STREAM_KINDS},
            "scenarios": [
                {**scenario.summary(), "ready": self.ready(scenario)}
                for scenario in self.scenarios.values()
            ],
        }

    def active(self) -> Session:
        if not self.session or self.session.state not in ACTIVE_STATES:
            raise web.HTTPConflict(reason="no active replay")
        return self.session

    def start(self, scenario_id: str, speed: float) -> None:
        if self.session and self.session.state in ACTIVE_STATES:
            raise web.HTTPConflict(reason="a replay is already active")
        scenario = self.scenarios.get(scenario_id)
        if scenario is None:
            raise web.HTTPNotFound(reason="unknown scenario_id")
        if not self.ready(scenario):
            raise web.HTTPConflict(reason="waiting for required collectors")
        self.session = Session(scenario, speed, uuid4().hex)
        self.session.run_clock()
        self.pending = None
        self.events.clear()
        self.changed.set()
        logger.info("replay_started replay_id=%s scenario=%s speed=%s", self.session.replay_id, scenario_id, speed)

    def pause(self) -> None:
        session = self.active()
        session.freeze()
        session.state = "paused"
        session.pause_reason = "manual"
        self.changed.set()

    def resume(self) -> None:
        session = self.active()
        if not self.ready(session.scenario):
            raise web.HTTPConflict(reason="waiting for required collectors")
        if session.state == "paused":
            session.run_clock()
        self.changed.set()

    def stop(self) -> None:
        session = self.active()
        session.freeze()
        session.state = "stopped"
        session.pause_reason = None
        self.pending = None
        self.changed.set()

    def set_speed(self, speed: float) -> None:
        session = self.active()
        session.freeze()
        session.speed = speed
        if session.state == "running":
            session.run_clock()
        self.changed.set()

    def attach(self, stream: str, websocket: web.WebSocketResponse) -> bool:
        if stream in self.collectors:
            return False
        self.collectors[stream] = websocket
        session = self.session
        if session and session.state == "paused" and session.pause_reason == "collector_disconnected" and self.ready(session.scenario):
            session.run_clock()
        self.changed.set()
        logger.info("collector_connected stream=%s", stream)
        return True

    def detach(self, stream: str, websocket: web.WebSocketResponse) -> None:
        if self.collectors.get(stream) is not websocket:
            return
        del self.collectors[stream]
        if self.pending and self.pending.websocket is websocket:
            self.pending = None
        session = self.session
        if session and session.state == "running" and stream in session.scenario.streams:
            session.freeze()
            session.state = "paused"
            session.pause_reason = "collector_disconnected"
        self.changed.set()
        logger.info("collector_disconnected stream=%s", stream)

    def acknowledge(self, websocket: web.WebSocketResponse, replay_id: str, sequence: int) -> None:
        pending = self.pending
        if not pending or (pending.websocket, pending.replay_id, pending.sequence) != (websocket, replay_id, sequence):
            return  # Late or duplicate acknowledgement, possibly from a stopped session.
        session = self.active()
        self.pending = None
        session.confirmed += 1
        session.sent = max(session.sent, sequence)
        if session.confirmed == len(session.scenario.messages):
            session.freeze()
            session.state = "finished"
            session.pause_reason = None
            logger.info("replay_finished replay_id=%s records=%s", replay_id, sequence)
        self.changed.set()

    async def wait(self, timeout: float | None = None) -> None:
        try:
            await asyncio.wait_for(self.changed.wait(), timeout)
        except TimeoutError:
            pass

    async def disconnect(self, websocket: web.WebSocketResponse) -> None:
        for stream, connected in list(self.collectors.items()):
            if connected is websocket:
                self.detach(stream, websocket)
                break
        await websocket.close(code=1011, message=b"replay acknowledgement timeout or send failure")

    async def play(self) -> None:
        while True:
            self.changed.clear()
            session = self.session
            try:
                await self.step(session)
            except Exception as exc:
                logger.exception("replay_failed")
                if session is self.session and session and session.state in ACTIVE_STATES:
                    session.freeze()
                    session.state = "failed"
                    session.error = str(exc)
                    session.pause_reason = None
                    self.pending = None

    async def step(self, session: Session | None) -> None:
        if self.pending:
            pending = self.pending
            remaining = pending.deadline - monotonic()
            if remaining <= 0:
                await self.disconnect(pending.websocket)
            else:
                await self.wait(remaining)
            return
        if not session or session.state != "running":
            await self.wait()
            return
        index = session.confirmed
        delay = (session.scenario.offset(index) - session.position()) / session.speed
        if delay > 0:
            await self.wait(delay)
            return
        message = session.scenario.messages[index]
        websocket = self.collectors[message.stream]
        sequence = index + 1
        self.pending = Pending(session.replay_id, sequence, websocket, monotonic() + self.ack_timeout)
        event_key = (session.replay_id, sequence)
        if event_key not in self.events:
            self.events[event_key] = normalized_event(message, session.scenario, session.replay_id, sequence)
        topic, key, value = self.events[event_key]
        envelope = {
            "type": "record",
            "replay_id": session.replay_id,
            "sequence": sequence,
            "stream": message.stream,
            "source": message.source,
            "topic": topic,
            "key": key,
            "value": value,
            "recording": {
                "scenario_id": session.scenario.scenario_id,
                "file": message.file,
                "sha256": message.sha256,
                "line": message.line,
            },
            "record": message.record,
        }
        try:
            await asyncio.wait_for(websocket.send_json(envelope), self.ack_timeout)
            session.sent = max(session.sent, sequence)
        except (TimeoutError, ConnectionError):
            await self.disconnect(websocket)


def create_app(scenarios: dict[str, Scenario], ack_timeout: float = 30) -> web.Application:
    replay = Replay(scenarios, ack_timeout)
    app = web.Application()

    async def worker(_app: web.Application):
        task = asyncio.create_task(replay.play())
        try:
            yield
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def shutdown(_app: web.Application) -> None:
        for websocket in list(replay.collectors.values()):
            await websocket.close(code=1001, message=b"server shutdown")

    async def control(request: web.Request) -> web.Response:
        action = request.match_info.get("action", "status")
        try:
            if action in {"start", "speed"}:
                try:
                    body = await request.json()
                except (ValueError, UnicodeError):
                    raise web.HTTPBadRequest(reason="expected JSON object")
                if not isinstance(body, dict):
                    raise web.HTTPBadRequest(reason="expected JSON object")
                if action == "start":
                    scenario_id = body.get("scenario_id")
                    if not isinstance(scenario_id, str) or not scenario_id:
                        raise web.HTTPBadRequest(reason="scenario_id is required")
                    replay.start(scenario_id, parse_speed(body.get("speed", 1)))
                else:
                    replay.set_speed(parse_speed(body.get("speed")))
            elif action in {"pause", "resume", "stop"}:
                {"pause": replay.pause, "resume": replay.resume, "stop": replay.stop}[action]()
            elif action != "status":
                raise web.HTTPNotFound(reason="unknown replay action")
        except web.HTTPException as exc:
            return web.json_response({"error": exc.reason}, status=exc.status)
        return web.json_response(replay.status())

    async def websocket_handler(request: web.Request) -> web.WebSocketResponse:
        stream = request.match_info["stream"]
        if stream not in STREAM_KINDS:
            raise web.HTTPNotFound()
        if stream in replay.collectors:
            raise web.HTTPConflict(reason="collector already connected")
        websocket = web.WebSocketResponse(heartbeat=15, max_msg_size=4096)
        await websocket.prepare(request)
        if not replay.attach(stream, websocket):
            await websocket.close(code=1008, message=b"collector already connected")
            return websocket
        try:
            async for message in websocket:
                if message.type in {WSMsgType.ERROR, WSMsgType.CLOSE}:
                    break
                if message.type != WSMsgType.TEXT:
                    await websocket.close(code=1008, message=b"expected JSON acknowledgement")
                    break
                try:
                    ack = json.loads(message.data)
                    if (not isinstance(ack, dict) or ack.get("type") != "ack"
                            or not isinstance(ack.get("replay_id"), str)
                            or type(ack.get("sequence")) is not int or ack["sequence"] < 1):
                        raise ValueError("invalid acknowledgement")
                except ValueError:
                    await websocket.close(code=1008, message=b"invalid acknowledgement")
                    break
                replay.acknowledge(websocket, ack["replay_id"], ack["sequence"])
        finally:
            replay.detach(stream, websocket)
        return websocket

    app.cleanup_ctx.append(worker)
    app.on_shutdown.append(shutdown)
    app.router.add_get("/replay/status", control)
    app.router.add_post("/replay/{action:start|pause|resume|stop|speed}", control)
    app.router.add_get("/ws/{stream}", websocket_handler)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--recordings-dir", type=Path, default=os.environ.get("REPLAY_RECORDINGS_DIR", DEFAULT_RECORDINGS))
    parser.add_argument("--host", default=os.environ.get("REPLAY_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=os.environ.get("REPLAY_PORT", "18086"))
    parser.add_argument("--ack-timeout", type=float, default=30)
    parser.add_argument("--check", action="store_true", help="validate recording manifests and exit")
    args = parser.parse_args()
    if not math.isfinite(args.ack_timeout) or args.ack_timeout <= 0:
        parser.error("--ack-timeout must be positive and finite")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    try:
        scenarios = load_scenarios(args.recordings_dir)
    except ValueError as exc:
        parser.error(str(exc))
    logger.info("loaded_scenarios count=%s directory=%s", len(scenarios), args.recordings_dir)
    if args.check:
        print(json.dumps([scenario.summary() for scenario in scenarios.values()], ensure_ascii=False, indent=2))
        return
    web.run_app(create_app(scenarios, args.ack_timeout), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
