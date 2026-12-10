"""Lightweight async S3-compatible object storage client (AWS SigV4 via httpx)."""

from __future__ import annotations

import hashlib
import hmac
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import quote, urlencode, urlsplit

import httpx

from ..config import get_settings

_CHUNK_SIZE = 256 * 1024


class S3StorageError(RuntimeError):
    """Raised when uploading to or reading from S3-compatible storage fails."""


def _sign(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).digest()


def _signing_key(secret_key: str, date_stamp: str, region: str, service: str = "s3") -> bytes:
    k_date = _sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _sign(k_date, region)
    k_service = _sign(k_region, service)
    return _sign(k_service, "aws4_request")


def _normalized_endpoint(raw_endpoint: str) -> str:
    clean = raw_endpoint.strip().rstrip("/")
    if not clean:
        return ""
    if clean.startswith(("http://", "https://")):
        return clean
    return f"https://{clean}"


def build_object_key(filename: str) -> str:
    prefix = get_settings().s3_prefix.strip("/")
    clean_name = filename.lstrip("/")
    return f"{prefix}/{clean_name}" if prefix else clean_name


def _canonical_uri(bucket: str, object_key: str) -> str:
    encoded_key = quote(object_key.lstrip("/"), safe="/-_.~")
    return f"/{bucket.strip('/')}/{encoded_key}"


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(_CHUNK_SIZE):
            digest.update(chunk)
    return digest.hexdigest()


async def _iter_file(path: Path):
    with path.open("rb") as handle:
        while chunk := handle.read(_CHUNK_SIZE):
            yield chunk


def _build_signed_headers(
    *,
    method: str,
    canonical_uri: str,
    host: str,
    region: str,
    access_key: str,
    secret_key: str,
    payload_hash: str,
    content_type: str | None = None,
) -> dict[str, str]:
    now = datetime.now(UTC)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")

    headers_map: dict[str, str] = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if content_type:
        headers_map["content-type"] = content_type

    sorted_keys = sorted(headers_map)
    canonical_headers = "".join(f"{k}:{headers_map[k]}\n" for k in sorted_keys)
    signed_headers = ";".join(sorted_keys)

    canonical_request = "\n".join(
        [
            method,
            canonical_uri,
            "",
            canonical_headers,
            signed_headers,
            payload_hash,
        ]
    )
    scope = f"{date_stamp}/{region}/s3/aws4_request"
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )
    signature = hmac.new(
        _signing_key(secret_key, date_stamp, region),
        string_to_sign.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    headers_map["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return headers_map


async def upload_file_to_s3(path: Path, filename: str, content_type: str) -> str:
    """Upload a local media file to the configured S3 bucket and return its object key."""
    settings = get_settings()
    if not settings.s3_enabled:
        raise S3StorageError("Konfigurasi S3 belum lengkap")

    endpoint = _normalized_endpoint(settings.s3_endpoint)
    host = urlsplit(endpoint).netloc
    bucket = settings.s3_bucket.strip("/")
    region = settings.s3_region.strip() or "us-east-1"
    access_key = settings.s3_access_key_id.get_secret_value().strip()
    secret_key = settings.s3_secret_access_key.get_secret_value().strip()

    object_key = build_object_key(filename)
    canonical_uri = _canonical_uri(bucket, object_key)
    payload_hash = _sha256_file(path)
    headers = _build_signed_headers(
        method="PUT",
        canonical_uri=canonical_uri,
        host=host,
        region=region,
        access_key=access_key,
        secret_key=secret_key,
        payload_hash=payload_hash,
        content_type=content_type,
    )
    headers["Content-Length"] = str(path.stat().st_size)
    headers.pop("host", None)

    url = f"{endpoint}{canonical_uri}"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=10.0)) as client:
            response = await client.put(url, headers=headers, content=_iter_file(path))
            if response.status_code not in {200, 201, 204}:
                raise S3StorageError(f"S3 upload gagal (HTTP {response.status_code}): {response.text[:300]}")
    except httpx.HTTPError as exc:
        raise S3StorageError(f"Gagal menghubungi S3 storage: {exc}") from exc
    return object_key


async def delete_s3_object(filename: str) -> None:
    """Delete an object from S3 (best-effort)."""
    settings = get_settings()
    if not settings.s3_enabled:
        return
    endpoint = _normalized_endpoint(settings.s3_endpoint)
    host = urlsplit(endpoint).netloc
    bucket = settings.s3_bucket.strip("/")
    region = settings.s3_region.strip() or "us-east-1"
    access_key = settings.s3_access_key_id.get_secret_value().strip()
    secret_key = settings.s3_secret_access_key.get_secret_value().strip()

    object_key = build_object_key(filename)
    canonical_uri = _canonical_uri(bucket, object_key)
    payload_hash = hashlib.sha256(b"").hexdigest()
    headers = _build_signed_headers(
        method="DELETE",
        canonical_uri=canonical_uri,
        host=host,
        region=region,
        access_key=access_key,
        secret_key=secret_key,
        payload_hash=payload_hash,
    )
    headers.pop("host", None)

    async with httpx.AsyncClient(timeout=15.0) as client:
        response = await client.delete(f"{endpoint}{canonical_uri}", headers=headers)
        if response.status_code not in {200, 202, 204, 404}:
            raise S3StorageError(f"S3 delete gagal (HTTP {response.status_code})")


def presign_s3_get_url(filename: str, *, expires_seconds: int | None = None) -> str:
    """Generate a temporary AWS SigV4 presigned GET URL for streaming video directly from S3."""
    settings = get_settings()
    if not settings.s3_enabled:
        raise S3StorageError("Konfigurasi S3 belum lengkap")

    endpoint = _normalized_endpoint(settings.s3_endpoint)
    host = urlsplit(endpoint).netloc
    bucket = settings.s3_bucket.strip("/")
    region = settings.s3_region.strip() or "us-east-1"
    access_key = settings.s3_access_key_id.get_secret_value().strip()
    secret_key = settings.s3_secret_access_key.get_secret_value().strip()
    ttl = max(60, min(604800, expires_seconds or settings.s3_presign_ttl_seconds))

    object_key = build_object_key(filename)
    canonical_uri = _canonical_uri(bucket, object_key)

    now = datetime.now(UTC)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    scope = f"{date_stamp}/{region}/s3/aws4_request"

    query_params = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": f"{access_key}/{scope}",
        "X-Amz-Date": amz_date,
        "X-Amz-Expires": str(ttl),
        "X-Amz-SignedHeaders": "host",
    }
    canonical_query = urlencode(sorted(query_params.items()), quote_via=quote)
    canonical_request = "\n".join(
        [
            "GET",
            canonical_uri,
            canonical_query,
            f"host:{host}\n",
            "host",
            "UNSIGNED-PAYLOAD",
        ]
    )
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )
    signature = hmac.new(
        _signing_key(secret_key, date_stamp, region),
        string_to_sign.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{endpoint}{canonical_uri}?{canonical_query}&X-Amz-Signature={signature}"
