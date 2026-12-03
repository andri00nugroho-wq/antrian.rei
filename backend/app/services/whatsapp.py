import hashlib
import re
from typing import Any

import httpx

from ..config import get_settings


class WaGatewayError(RuntimeError):
    def __init__(
        self,
        message: str,
        *,
        retryable: bool = True,
        customer_not_found: bool = False,
    ) -> None:
        super().__init__(message)
        self.retryable = retryable
        self.customer_not_found = customer_not_found


def _message_data(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    data = payload.get("data")
    return data if isinstance(data, dict) else payload


def extract_text(payload: Any) -> str:
    data = _message_data(payload)
    content = data.get("content")
    if isinstance(content, str) and content.strip():
        return content.strip()

    sources = [data]
    raw = data.get("raw")
    if isinstance(raw, dict):
        sources.append(raw)
    for source in sources:
        text = source.get("text")
        if isinstance(text, dict) and isinstance(text.get("body"), str):
            return text["body"].strip()
        interactive = source.get("interactive")
        if isinstance(interactive, dict):
            for key in ("button_reply", "list_reply"):
                reply = interactive.get(key)
                if isinstance(reply, dict):
                    value = reply.get("id") or reply.get("title")
                    if value:
                        return str(value).strip()
        for key in ("button_reply", "list_reply"):
            reply = source.get(key)
            if isinstance(reply, dict):
                value = reply.get("id") or reply.get("title")
                if value:
                    return str(value).strip()
    return ""


def _phone_digits(phone: Any) -> str:
    if isinstance(phone, dict):
        phone = phone.get("number") or phone.get("phone") or phone.get("id")
    digits = re.sub(r"\D", "", str(phone or ""))
    if digits.startswith("0"):
        digits = "62" + digits[1:]
    return digits


def extract_phone(payload: Any) -> str:
    data = _message_data(payload)
    raw = data.get("raw")
    phone = data.get("customer_phone") or data.get("phone_number") or data.get("phone")
    if not phone and isinstance(raw, dict):
        phone = raw.get("from")
    return _phone_digits(phone)


def extract_provider_message_id(payload: Any) -> str | None:
    data = _message_data(payload)
    candidate = data.get("message_id") or data.get("provider_message_id")
    if isinstance(candidate, (str, int)) and str(candidate):
        return str(candidate)
    raw = data.get("raw")
    if isinstance(raw, dict):
        candidate = raw.get("id")
        if isinstance(candidate, (str, int)) and str(candidate):
            return str(candidate)
    return None


def normalize_phone(phone: str) -> str:
    digits = _phone_digits(phone)
    if len(digits) < 10 or len(digits) > 15 or not digits.startswith("62"):
        raise WaGatewayError("Nomor WhatsApp tidak valid", retryable=False)
    return digits


class DialClient:
    """Outbound WhatsApp template client for Dial.id WABA v2 API."""

    def __init__(
        self,
        *,
        api_url: str | None = None,
        api_key: str | None = None,
        api_password: str | None = None,
        client_sid: str | None = None,
    ) -> None:
        settings = get_settings()
        self.api_url = (api_url or settings.dial_api_url).strip()
        self.api_key = (api_key or settings.dial_api_key.get_secret_value()).strip()
        self.api_password = (api_password or settings.dial_api_password.get_secret_value()).strip()
        self.client_sid = (client_sid or settings.dial_client_sid).strip()

    async def send_template(
        self,
        phone: str,
        template_name: str,
        body_params: dict[str, str],
        *,
        ref_id: str,
    ) -> str | None:
        if not self.api_url or not self.api_key or not self.api_password or not self.client_sid:
            raise WaGatewayError("Konfigurasi Dial.id API belum lengkap", retryable=False)

        to_phone = normalize_phone(phone)
        clean_ref_id = re.sub(r"[^A-Za-z0-9]", "", ref_id)[:30]
        auth_token = hashlib.sha256(
            f"{clean_ref_id}{self.api_key}{self.api_password}".encode()
        ).hexdigest()
        payload = {
            "clientSid": self.client_sid,
            "refId": clean_ref_id,
            "key": self.api_key,
            "to": to_phone,
            "template": {
                "name": template_name,
                "body": body_params,
            },
        }
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                response = await client.post(
                    self.api_url,
                    json=payload,
                    headers={"Authorization": auth_token},
                )
        except httpx.TimeoutException as exc:
            raise WaGatewayError("Timeout menghubungi Dial.id API", retryable=True) from exc
        except httpx.HTTPError as exc:
            raise WaGatewayError(f"Gagal menghubungi Dial.id API: {exc}", retryable=True) from exc

        if response.status_code == 429 or response.status_code >= 500:
            raise WaGatewayError(f"Dial.id API mengembalikan HTTP {response.status_code}", retryable=True)
        if response.status_code >= 400:
            detail = response.text.strip()[:240]
            raise WaGatewayError(
                f"Dial.id API menolak permintaan (HTTP {response.status_code}): {detail}",
                retryable=False,
            )

        try:
            data = response.json()
        except ValueError:
            return clean_ref_id

        if isinstance(data, dict):
            rc = str(data.get("rc") or "").strip()
            if rc and rc != "1":
                rm = str(data.get("rm") or "Permintaan ditolak Dial.id").strip()
                retryable = rc in {"2", "5"}
                raise WaGatewayError(f"Dial.id API error (rc={rc}): {rm}", retryable=retryable)
            inner = data.get("data") if isinstance(data.get("data"), dict) else data
            for key in ("message_id", "provider_message_id", "id", "refId"):
                val = inner.get(key) or data.get(key)
                if isinstance(val, (str, int)) and str(val).strip():
                    return str(val).strip()
        return clean_ref_id
