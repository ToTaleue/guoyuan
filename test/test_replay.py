"""Exercise the replay service over actual localhost HTTP and WebSocket connections."""

import asyncio
import hashlib
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from aiohttp import ClientSession, WSMsgType, WSServerHandshakeError, web

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "data-pipelines/replay"))
from recordings import load_scenarios
from server import create_app


def make_scenario(root: Path, offsets=(0, 1, 2)) -> Path:
    directory = root / "demo"
    directory.mkdir()
    start = datetime(2025, 1, 1, tzinfo=timezone.utc)
    records = {"market": [], "news": []}
    for index, offset in enumerate(offsets):
        stream = "news" if index % 2 else "market"
        payload = {"_id": "news-1", "title": "BTC sample", "time": 1735689601000} if stream == "news" else {
            "e": "kline", "s": "BTCUSDT", "k": {
                "t": 1735689600000, "T": 1735689659999, "i": "1m", "o": "99900",
                "h": "100100", "l": "99800", "c": "100000", "v": "2.5", "q": "250000",
                "n": 15, "x": True,
            }
        }
        records[stream].append({"kind": stream, "received_at": (start + timedelta(seconds=offset)).isoformat(), "payload": payload})
    files = []
    for stream, messages in records.items():
        if not messages:
            continue
        path = directory / f"{stream}.jsonl"
        data = "".join(json.dumps(message) + "\n" for message in messages).encode()
        path.write_bytes(data)
        files.append({"stream": stream, "source": "binance" if stream == "market" else "news-replay",
                      "file": path.name, "sha256": hashlib.sha256(data).hexdigest(), "record_count": len(messages)})
    manifest = directory / "manifest.json"
    manifest.write_text(json.dumps({"format_version": 1, "scenario_id": "demo", "assets": ["BTCUSDT"],
                                    "asset_map": {"BTCUSDT": "42"},
                                    "received_from": start.isoformat(),
                                    "received_to": (start + timedelta(seconds=offsets[-1])).isoformat(), "files": files}))
    return manifest


class RecordingTest(unittest.TestCase):
    def test_manifest_integrity_and_order(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            manifest = make_scenario(root)
            scenario = load_scenarios(root)["demo"]
            self.assertEqual([message.stream for message in scenario.messages], ["market", "news", "market"])
            self.assertEqual([message.line for message in scenario.messages], [1, 1, 2])
            self.assertEqual(scenario.duration, 2)
            data = json.loads(manifest.read_text())
            data["files"][0]["record_count"] += 1
            manifest.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "record_count"):
                load_scenarios(root)
            data["files"][0]["record_count"] -= 1
            manifest.write_text(json.dumps(data))
            (manifest.parent / "news.jsonl").write_text("{}\n")
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                load_scenarios(root)

    def test_reject_login_capture(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            manifest = make_scenario(root)
            data = json.loads(manifest.read_text())
            entry = data["files"][1]
            path = manifest.parent / entry["file"]
            contents = b'{"kind":"login","payload":{}}\n'
            path.write_bytes(contents)
            entry["sha256"] = hashlib.sha256(contents).hexdigest()
            manifest.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "expected news business record"):
                load_scenarios(root)


class ReplayTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        root = Path(self.temporary.name)
        make_scenario(root)
        self.runner = web.AppRunner(create_app(load_scenarios(root), ack_timeout=0.6))
        await self.runner.setup()
        self.addAsyncCleanup(self.runner.cleanup)
        site = web.TCPSite(self.runner, "127.0.0.1", 0)
        await site.start()
        self.url = f"http://127.0.0.1:{self.runner.addresses[0][1]}"
        self.client = ClientSession()
        self.addAsyncCleanup(self.client.close)

    async def status(self):
        async with self.client.get(self.url + "/replay/status") as response:
            self.assertEqual(response.status, 200)
            return await response.json()

    async def control(self, action, body=None, expected=200):
        async with self.client.post(self.url + "/replay/" + action, json=body) as response:
            self.assertEqual(response.status, expected, await response.text())
            return await response.json()

    async def wait_status(self, predicate):
        async with asyncio.timeout(3):
            while True:
                status = await self.status()
                if predicate(status):
                    return status
                await asyncio.sleep(0.01)

    async def connect(self, stream):
        websocket = await self.client.ws_connect(self.url + "/ws/" + stream)
        self.addAsyncCleanup(websocket.close)
        await self.wait_status(lambda status: status["collectors"][stream])
        return websocket

    async def receive(self, websocket):
        return await websocket.receive_json(timeout=3)

    async def ack(self, websocket, message):
        await websocket.send_json({"type": "ack", "replay_id": message["replay_id"], "sequence": message["sequence"]})

    async def start(self, speed=1):
        return await self.control("start", {"scenario_id": "demo", "speed": speed})

    async def test_wait_pause_speed_resume_finish_and_restart(self):
        self.assertEqual((await self.status())["state"], "idle")
        await self.control("start", {"scenario_id": "demo"}, expected=409)
        market = await self.connect("market")
        news = await self.connect("news")
        self.assertTrue((await self.status())["scenarios"][0]["ready"])
        with self.assertRaises(WSServerHandshakeError) as error:
            await self.client.ws_connect(self.url + "/ws/market")
        self.assertEqual(error.exception.status, 409)
        await self.control("start", {"scenario_id": "missing"}, expected=404)
        await self.control("start", {"scenario_id": "demo", "speed": True}, expected=400)
        await self.control("start", {"scenario_id": "demo", "speed": "fast"}, expected=400)
        initial = await self.start()
        first = await self.receive(market)
        self.assertEqual(first["sequence"], 1)
        self.assertEqual(first["record"]["payload"]["s"], "BTCUSDT")
        self.assertEqual(first["topic"], "market.kline")
        self.assertEqual(first["key"], f"{initial['replay_id']}:42")
        self.assertEqual(first["value"]["event_type"], "market.kline")
        self.assertEqual(first["value"]["payload"]["asset_id"], "42")
        self.assertEqual(first["value"]["event_id"], f"{initial['replay_id']}:1")
        self.assertEqual(first["recording"]["line"], 1)
        await self.ack(market, first)
        await self.wait_status(lambda status: status["confirmed_records"] == 1)
        paused = await self.control("pause")
        await self.control("speed", {"speed": 100})
        with self.assertRaises(asyncio.TimeoutError):
            await news.receive(timeout=0.1)
        self.assertEqual((await self.status())["position_seconds"], paused["position_seconds"])
        await self.control("resume")
        second = await self.receive(news)
        self.assertEqual(second["sequence"], 2)
        self.assertEqual(second["record"]["payload"]["_id"], "news-1")
        self.assertEqual(second["replay_id"], initial["replay_id"])
        await self.ack(news, second)
        third = await self.receive(market)
        self.assertEqual(third["sequence"], 3)
        await self.ack(market, third)
        finished = await self.wait_status(lambda status: status["state"] == "finished")
        self.assertEqual(finished["confirmed_records"], 3)
        self.assertEqual(finished["sent_records"], 3)
        restarted = await self.start()
        self.assertNotEqual(restarted["replay_id"], initial["replay_id"])
        new_first = await self.receive(market)
        self.assertEqual(new_first["sequence"], 1)
        # A delayed acknowledgement from the previous session must not move the new cursor.
        await self.ack(market, first)
        await self.control("stop")
        await self.ack(market, new_first)
        stopped = await self.status()
        self.assertEqual(stopped["state"], "stopped")
        self.assertEqual(stopped["confirmed_records"], 0)

    async def test_running_speed_change_preserves_clock(self):
        market = await self.connect("market")
        news = await self.connect("news")
        await self.start(0.5)
        first = await self.receive(market)
        await self.ack(market, first)
        await self.wait_status(lambda status: status["confirmed_records"] == 1)
        with self.assertRaises(asyncio.TimeoutError):
            await news.receive(timeout=0.15)
        before = await self.status()
        changed = await self.control("speed", {"speed": 100})
        self.assertGreaterEqual(changed["position_seconds"], before["position_seconds"])
        self.assertLess(changed["position_seconds"], 1)
        second = await news.receive_json(timeout=0.5)
        self.assertEqual(second["sequence"], 2)
        await self.ack(news, second)
        third = await market.receive_json(timeout=0.5)
        await self.ack(market, third)
        await self.wait_status(lambda status: status["state"] == "finished")

    async def test_disconnect_replays_unconfirmed_record(self):
        market = await self.connect("market")
        news = await self.connect("news")
        await self.start(100)
        first = await self.receive(market)
        await market.close()
        paused = await self.wait_status(lambda status: status["state"] == "paused")
        self.assertEqual(paused["pause_reason"], "collector_disconnected")
        self.assertEqual(paused["confirmed_records"], 0)
        await self.control("resume", expected=409)
        market = await self.connect("market")
        repeated = await self.receive(market)
        self.assertEqual(first, repeated)
        await self.ack(market, repeated)
        second = await self.receive(news)
        self.assertEqual(second["sequence"], 2)
        await self.control("pause")
        await news.close()
        await self.wait_status(lambda status: not status["collectors"]["news"])
        news = await self.connect("news")
        self.assertEqual((await self.status())["pause_reason"], "manual")
        await self.control("resume")
        self.assertEqual(second, await self.receive(news))
        await self.ack(news, second)
        third = await self.receive(market)
        await self.ack(market, third)
        await self.wait_status(lambda status: status["state"] == "finished")

    async def test_ack_timeout_requires_reconnect(self):
        market = await self.connect("market")
        await self.connect("news")
        await self.start(100)
        first = await self.receive(market)
        # Read the close frame but deliberately do not acknowledge the record.
        closed = await market.receive(timeout=3)
        self.assertEqual(closed.type, WSMsgType.CLOSE)
        paused = await self.wait_status(lambda status: status["state"] == "paused")
        self.assertEqual(paused["confirmed_records"], 0)
        replacement = await self.connect("market")
        self.assertEqual(first, await self.receive(replacement))
        await self.control("stop")


if __name__ == "__main__":
    unittest.main()
