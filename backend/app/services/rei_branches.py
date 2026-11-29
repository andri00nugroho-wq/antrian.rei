from __future__ import annotations

import math
import re
import time
from dataclasses import dataclass
from urllib.parse import urlparse

import httpx

from ..config import Settings, get_settings

REQUEST_TIMEOUT = httpx.Timeout(10.0, connect=4.0)
_CACHE_TTL_SECONDS = 300.0
_REI_CACHE: tuple[float, list["ReiBranch"]] | None = None


@dataclass(frozen=True)
class ReiBranch:
    source_id: str
    code: str
    name: str
    address: str | None = None
    city: str | None = None
    province: str | None = None
    hours: str | None = None
    map_link: str | None = None
    latitude: float | None = None
    longitude: float | None = None


class ReiBranchError(RuntimeError):
    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


def _text(record: dict, keys: tuple[str, ...]) -> str | None:
    for key in keys:
        value = record.get(key)
        if isinstance(value, (str, int)) and not isinstance(value, bool):
            text = str(value).strip()
            if text:
                return text
    return None


def _coord(record: dict, keys: tuple[str, ...]) -> float | None:
    for key in keys:
        value = record.get(key)
        if isinstance(value, bool) or value is None:
            continue
        try:
            num = float(value)
        except (TypeError, ValueError):
            continue
        if math.isfinite(num):
            return num
    return None


def _extract_records(payload: object) -> list | None:
    if isinstance(payload, list):
        return payload
    if not isinstance(payload, dict):
        return None
    if payload.get("success") is False:
        raise ReiBranchError("Direktori cabang REI menolak permintaan.")
    if any(key in payload for key in ("code", "branch_code", "kode", "kode_cabang", "branch_number", "name", "branch_name", "nama", "nama_cabang", "title")):
        return [payload]
    for key in ("data", "branches", "items"):
        if key in payload:
            records = _extract_records(payload[key])
            if records is not None:
                return records
    return None


def _branch_code(value: str) -> str:
    code = re.sub(r"[^A-Z0-9]+", "-", value.upper()).strip("-")
    if not code:
        raise ReiBranchError("Format data cabang REI tidak dikenali.")
    if len(code) == 1:
        code = f"BR-{code}"
    if len(code) > 24:
        raise ReiBranchError("Kode cabang dari REI melebihi 24 karakter.")
    return code


def normalize_rei_branches(payload: object) -> list[ReiBranch]:
    records = _extract_records(payload)
    if records is None:
        raise ReiBranchError("Format data cabang REI tidak dikenali.")
    branches: list[ReiBranch] = []
    codes: set[str] = set()
    for record in records:
        if not isinstance(record, dict):
            raise ReiBranchError("Format data cabang REI tidak dikenali.")
        if record.get("is_junk") is True:
            continue
        name = _text(record, ("name", "branch_name", "nama", "nama_cabang", "title"))
        raw_code = _text(record, ("code", "branch_code", "kode", "kode_cabang", "branch_number"))
        if not name or len(name) > 120:
            raise ReiBranchError("Nama cabang dari REI tidak valid.")
        code = _branch_code(raw_code or name)
        if code in codes:
            raise ReiBranchError("Direktori cabang REI memuat kode cabang ganda.")
        source_id = _text(record, ("id", "branch_id", "cabang_id", "uuid")) or code
        if len(source_id) > 160:
            raise ReiBranchError("ID cabang dari REI tidak valid.")
        codes.add(code)
        branches.append(
            ReiBranch(
                source_id=source_id,
                code=code,
                name=name,
                address=_text(record, ("address", "alamat")),
                city=_text(record, ("city", "kota")),
                province=_text(record, ("province", "provinsi")),
                hours=_text(record, ("hours", "jam_operasional")),
                map_link=_text(record, ("map_link", "maps_url")),
                latitude=_coord(record, ("latitude", "lat")),
                longitude=_coord(record, ("longitude", "lng", "lon")),
            )
        )
    return sorted(branches, key=lambda branch: (branch.name.casefold(), branch.code))


def _validate_url(value: str) -> str:
    url = value.strip()
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.username or parsed.password or parsed.fragment:
        raise ReiBranchError("URL direktori cabang REI tidak valid.", status_code=503)
    if parsed.scheme == "http" and parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ReiBranchError("URL direktori cabang REI non-lokal harus menggunakan HTTPS.", status_code=503)
    return url


async def fetch_rei_branches(settings: Settings | None = None) -> list[ReiBranch]:
    settings = settings or get_settings()
    api_key = settings.rei_branch_api_key.get_secret_value().strip()
    if not api_key:
        raise ReiBranchError("Direktori cabang REI belum dikonfigurasi di server.", status_code=503)
    url = _validate_url(settings.rei_branch_api_url)
    branches_by_code: dict[str, ReiBranch] = {}
    params: dict[str, int] | None = None
    previous_offset = -1
    try:
        async with httpx.AsyncClient(
            timeout=REQUEST_TIMEOUT,
            follow_redirects=False,
            trust_env=False,
            headers={"Accept": "application/json", "Authorization": f"Bearer {api_key}"},
        ) as client:
            for _ in range(100):
                response = await client.get(url, params=params)
                if response.status_code in {401, 403}:
                    raise ReiBranchError("Kunci API direktori cabang REI tidak valid atau tidak memiliki akses.")
                if response.status_code == 429:
                    raise ReiBranchError("Direktori cabang REI sedang membatasi permintaan. Coba lagi sebentar.", status_code=503)
                if response.status_code >= 400:
                    raise ReiBranchError(f"Direktori cabang REI mengembalikan status HTTP {response.status_code}.")
                try:
                    payload = response.json()
                except ValueError as exc:
                    raise ReiBranchError("Direktori cabang REI mengembalikan data yang tidak valid.") from exc

                for branch in normalize_rei_branches(payload):
                    if branch.code in branches_by_code:
                        raise ReiBranchError("Direktori cabang REI memuat kode cabang ganda.")
                    branches_by_code[branch.code] = branch

                pagination = payload.get("pagination") if isinstance(payload, dict) else None
                if not isinstance(pagination, dict) or pagination.get("has_more") is not True:
                    break
                offset = pagination.get("offset")
                count = pagination.get("count")
                limit = pagination.get("limit")
                if not all(isinstance(value, int) and not isinstance(value, bool) for value in (offset, count, limit)):
                    raise ReiBranchError("Metadata pagination direktori cabang REI tidak valid.")
                next_offset = offset + count
                if offset < 0 or offset <= previous_offset or count <= 0 or limit <= 0 or next_offset <= offset:
                    raise ReiBranchError("Pagination direktori cabang REI tidak bergerak maju.")
                previous_offset = offset
                params = {"offset": next_offset, "limit": limit}
            else:
                raise ReiBranchError("Direktori cabang REI memiliki terlalu banyak halaman.")
    except httpx.TimeoutException as exc:
        raise ReiBranchError("Direktori cabang REI tidak merespons tepat waktu.", status_code=504) from exc
    except httpx.HTTPError as exc:
        raise ReiBranchError("Tidak dapat menghubungi direktori cabang REI.") from exc
    return sorted(branches_by_code.values(), key=lambda branch: (branch.name.casefold(), branch.code))


async def fetch_rei_branches_cached(settings: Settings | None = None) -> list[ReiBranch]:
    global _REI_CACHE
    now = time.monotonic()
    if _REI_CACHE and now - _REI_CACHE[0] < _CACHE_TTL_SECONDS:
        return _REI_CACHE[1]
    try:
        branches = await fetch_rei_branches(settings)
    except ReiBranchError:
        return _REI_CACHE[1] if _REI_CACHE else []
    _REI_CACHE = (now, branches)
    return branches
