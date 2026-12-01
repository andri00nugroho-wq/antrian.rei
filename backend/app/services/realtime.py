import asyncio
import json
from datetime import UTC, datetime
from typing import Any

import redis.asyncio as redis
from fastapi import WebSocket
from redis.exceptions import RedisError

from ..config import get_settings


class ConnectionManager:
    def __init__(self) -> None:
        self._connections: dict[str, set[WebSocket]] = {}
        self._lock = asyncio.Lock()

    async def connect(self, channel: str, websocket: WebSocket) -> None:
        await websocket.accept()
        async with self._lock:
            self._connections.setdefault(channel, set()).add(websocket)

    async def disconnect(self, channel: str, websocket: WebSocket) -> None:
        async with self._lock:
            connections = self._connections.get(channel)
            if connections:
                connections.discard(websocket)
                if not connections:
                    self._connections.pop(channel, None)

    async def broadcast(self, channel: str, event: str, data: Any) -> None:
        async with self._lock:
            connections = list(self._connections.get(channel, set()))
        if not connections:
            return
        message = json.dumps(
            {"channel": channel, "event": event, "data": data, "sent_at": datetime.now(UTC).isoformat()},
            default=str,
        )
        dead: list[WebSocket] = []
        for websocket in connections:
            try:
                await websocket.send_text(message)
            except Exception:
                dead.append(websocket)
        for websocket in dead:
            await self.disconnect(channel, websocket)


class RealtimeHub:
    def __init__(self) -> None:
        self.manager = ConnectionManager()
        self.redis: redis.Redis | None = None
        self._subscriber_task: asyncio.Task | None = None
        self._stopped = asyncio.Event()

    async def startup(self) -> None:
        self._stopped.clear()
        if self._subscriber_task is None or self._subscriber_task.done():
            self._subscriber_task = asyncio.create_task(self._subscribe_forever())

    async def shutdown(self) -> None:
        self._stopped.set()
        if self._subscriber_task:
            self._subscriber_task.cancel()
            try:
                await self._subscriber_task
            except asyncio.CancelledError:
                pass
            self._subscriber_task = None
        if self.redis:
            await self.redis.aclose()
            self.redis = None

    async def _subscribe_forever(self) -> None:
        delay = 1.0
        while not self._stopped.is_set():
            client = None
            pubsub = None
            try:
                client = redis.from_url(get_settings().redis_url, decode_responses=True)
                await asyncio.wait_for(client.ping(), timeout=1.5)
                self.redis = client
                pubsub = client.pubsub()
                await pubsub.subscribe("antrian:events")
                delay = 1.0
                async for message in pubsub.listen():
                    if message.get("type") != "message":
                        continue
                    try:
                        payload = json.loads(message["data"])
                        await self.manager.broadcast(payload["channel"], payload["event"], payload["data"])
                    except (ValueError, KeyError, TypeError):
                        continue
            except asyncio.CancelledError:
                raise
            except Exception:
                pass
            finally:
                if pubsub:
                    try:
                        await pubsub.aclose()
                    except Exception:
                        pass
                if self.redis is client:
                    self.redis = None
                if client:
                    try:
                        await client.aclose()
                    except Exception:
                        pass
            if not self._stopped.is_set():
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30.0)

    async def publish(self, channel: str, event: str, data: Any) -> None:
        if self.redis:
            payload = {"channel": channel, "event": event, "data": data}
            try:
                if channel.startswith("display."):
                    branch_code = channel.split(".", 1)[1].strip().upper()
                    await self.redis.delete(f"antrian:cache:display:{branch_code}")
                await self.redis.publish("antrian:events", json.dumps(payload, default=str))
                return
            except RedisError:
                pass
        await self.manager.broadcast(channel, event, data)


hub = RealtimeHub()
