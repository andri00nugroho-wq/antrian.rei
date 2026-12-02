import ipaddress
import math
import time
from collections import deque
from dataclasses import dataclass

from fastapi import HTTPException, Request, WebSocket, status
from redis.exceptions import RedisError

from .realtime import hub

_RATE_SCRIPT = """
local current = redis.call('INCR', KEYS[1])
if current == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return current
"""
_local_hits: dict[str, deque[float]] = {}
_local_login_failures: dict[str, list[float]] = {}


@dataclass(frozen=True)
class RatePolicy:
    category: str
    limit: int
    window_seconds: int


_POLICIES = (
    RatePolicy("kiosk", 240, 60),
    RatePolicy("booking", 30, 300),
    RatePolicy("backup", 120, 60),
    RatePolicy("webhook", 240, 60),
    RatePolicy("socket-ticket", 120, 60),
    RatePolicy("kiosk-ticket", 120, 60),
    RatePolicy("kiosk-lookup", 60, 60),
    RatePolicy("auth-me", 120, 60),
    RatePolicy("auth-password", 10, 300),
    RatePolicy("prices", 120, 60),
    RatePolicy("display", 240, 60),
    RatePolicy("superadmin", 180, 60),
    RatePolicy("admin", 180, 60),
    RatePolicy("counters", 180, 60),
    RatePolicy("tickets", 180, 60),
    RatePolicy("public", 120, 60),
)


def client_ip(request: Request | WebSocket) -> str:
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    for candidate in (forwarded, request.client.host if request.client else ""):
        try:
            return str(ipaddress.ip_address(candidate))
        except ValueError:
            continue
    return "unknown"


def policy_for(method: str, path: str) -> RatePolicy | None:
    if method == "GET" and path == "/api/kiosk/qr":
        return _POLICIES[0]
    if method == "POST" and path == "/api/kiosk/tickets":
        return _POLICIES[5]
    if method == "GET" and path == "/api/kiosk/customer-lookup":
        return _POLICIES[6]
    if method == "POST" and path == "/api/public/bookings":
        return _POLICIES[1]
    if method == "POST" and path == "/api/tickets/backup":
        return _POLICIES[2]
    if method == "POST" and path in {"/api/webhooks/apico-id", "/api/webhooks/whatsapp"}:
        return _POLICIES[3]
    if method == "POST" and path == "/api/realtime/ticket":
        return _POLICIES[4]
    if path == "/api/auth/me":
        return _POLICIES[7]
    if method == "POST" and path == "/api/auth/change-password":
        return _POLICIES[8]
    if path == "/api/prices":
        return _POLICIES[9]
    if path.startswith("/api/display"):
        return _POLICIES[10]
    if path.startswith("/api/superadmin"):
        return _POLICIES[11]
    if path.startswith("/api/admin"):
        return _POLICIES[12]
    if path.startswith("/api/counters"):
        return _POLICIES[13]
    if path.startswith("/api/tickets"):
        return _POLICIES[14]
    if path.startswith("/api/public"):
        return _POLICIES[15]
    return None


async def check_rate_limit_info(category: str, identifier: str, limit: int, window_seconds: int) -> tuple[bool, int, int]:
    key = f"antrian:rate:{category}:{identifier}"
    redis_client = hub.redis
    if redis_client is not None and callable(getattr(redis_client, "eval", None)):
        try:
            count = int(await redis_client.eval(_RATE_SCRIPT, 1, key, window_seconds))
            remaining = max(0, limit - count)
            return count <= limit, remaining, max(1, window_seconds)
        except (RedisError, TypeError, ValueError):
            pass
    now = time.monotonic()
    hits = _local_hits.setdefault(key, deque())
    while hits and hits[0] <= now - window_seconds:
        hits.popleft()
    if len(hits) >= limit:
        retry_after = max(1, math.ceil(hits[0] + window_seconds - now))
        return False, 0, retry_after
    hits.append(now)
    remaining = max(0, limit - len(hits))
    return True, remaining, max(1, window_seconds)


async def check_rate_limit(category: str, identifier: str, limit: int, window_seconds: int) -> tuple[bool, int]:
    allowed, _remaining, retry_after = await check_rate_limit_info(category, identifier, limit, window_seconds)
    return allowed, (0 if allowed else retry_after)


async def enforce_rate_limit(category: str, identifier: str, limit: int, window_seconds: int) -> dict[str, str]:
    allowed, remaining, reset_seconds = await check_rate_limit_info(category, identifier, limit, window_seconds)
    headers = {
        "X-RateLimit-Limit": str(limit),
        "X-RateLimit-Remaining": str(remaining),
        "X-RateLimit-Reset": str(reset_seconds),
    }
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Terlalu banyak permintaan. Silakan coba lagi nanti.",
            headers={**headers, "Retry-After": str(reset_seconds)},
        )
    return headers


def request_identity(request: Request | WebSocket, suffix: str = "") -> str:
    identity = client_ip(request)
    return f"{identity}:{suffix}" if suffix else identity


def request_device_identity(request: Request, category: str) -> str:
    ip = client_ip(request)
    if category in {"kiosk", "kiosk-ticket"}:
        branch = (request.query_params.get("branch") or "default").strip().upper()[:24]
        device = (request.headers.get("x-kiosk-id") or request.query_params.get("kiosk_id") or "").strip()[:40]
        if device:
            return f"{ip}:{branch}:{device}"
        return f"{ip}:{branch}"
    return ip


async def record_failed_login(user_id: str, window_seconds: int = 1800) -> int:
    key = f"antrian:login_fail:{user_id}"
    redis_client = hub.redis
    if redis_client is not None and callable(getattr(redis_client, "eval", None)):
        try:
            return int(await redis_client.eval(_RATE_SCRIPT, 1, key, window_seconds))
        except (RedisError, TypeError, ValueError):
            pass
    now = time.monotonic()
    hits = [t for t in _local_login_failures.get(key, []) if t > now - window_seconds]
    hits.append(now)
    _local_login_failures[key] = hits
    return len(hits)


async def clear_failed_login(user_id: str) -> None:
    key = f"antrian:login_fail:{user_id}"
    _local_login_failures.pop(key, None)
    redis_client = hub.redis
    if redis_client is not None and callable(getattr(redis_client, "delete", None)):
        try:
            await redis_client.delete(key)
        except RedisError:
            pass
