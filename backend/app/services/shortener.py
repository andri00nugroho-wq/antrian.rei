import logging

import httpx

from ..config import get_settings

logger = logging.getLogger("antrian.shortener")


async def shorten_url(target_url: str) -> str:
    """Shorten a tracking/rating URL via the external shortlink worker, falling back safely on error."""
    settings = get_settings()
    api_url = settings.shortener_api_url.strip()
    api_key = settings.shortener_api_key.get_secret_value().strip()
    if not settings.shortener_enabled or not api_url or not api_key:
        return target_url

    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            response = await client.post(
                api_url,
                json={"url": target_url},
                headers={"X-API-Key": api_key},
            )
        if response.status_code in {200, 201}:
            data = response.json()
            if isinstance(data, dict):
                short_url = str(data.get("short_url") or "").strip()
                if short_url.startswith(("https://", "http://")):
                    return short_url
        logger.warning("Shortlink worker returned HTTP %s; using original URL", response.status_code)
    except Exception as exc:
        logger.warning("Shortlink worker unavailable (%s); using original URL", exc)
    return target_url
