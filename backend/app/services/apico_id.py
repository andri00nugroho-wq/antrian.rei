import re
from typing import Any

import httpx

from ..config import get_settings


class ApiCoIdError(RuntimeError):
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
        raise ApiCoIdError("Nomor WhatsApp tidak valid", retryable=False)
    return digits


class ApiCoIdClient:
    def __init__(
        self,
        *,
        enabled: bool | None = None,
        api_base_url: str | None = None,
        auth_token: str | None = None,
        phone_number_id: str | None = None,
    ) -> None:
        self.settings = get_settings()
        self.enabled_override = enabled
        self.api_base_url_override = api_base_url
        self.auth_token_override = auth_token
        self.phone_number_id_override = phone_number_id

    @property
    def enabled(self) -> bool:
        enabled = self.settings.apico_id_enabled if self.enabled_override is None else self.enabled_override
        base_url = self.settings.apico_id_api_base_url if self.api_base_url_override is None else self.api_base_url_override
        return enabled and bool(base_url)

    def _headers(self) -> dict[str, str]:
        token = (
            self.settings.apico_id_auth_token.get_secret_value()
            if self.auth_token_override is None
            else self.auth_token_override
        )
        return {
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        }

    def _base_url(self) -> str:
        return (
            self.settings.apico_id_api_base_url
            if self.api_base_url_override is None
            else self.api_base_url_override
        )

    def _payload(self, phone: str, text: str, buttons: list[dict[str, str]] | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "phone_number": phone,
            "channel": "whatsapp",
        }
        phone_number_id = (
            self.settings.apico_id_phone_number_id
            if self.phone_number_id_override is None
            else self.phone_number_id_override
        )
        if phone_number_id:
            payload["whatsapp_phone_number_id"] = phone_number_id
        if buttons:
            payload["message_type"] = "interactive"
            payload["interactive"] = {
                "type": "button",
                "body": {"text": text},
                "action": {
                    "buttons": [
                        {
                            "type": "reply",
                            "reply": {"id": button["id"], "title": button["title"][:20]},
                        }
                        for button in buttons[:3]
                    ]
                },
            }
        else:
            payload["message_type"] = "text"
            payload["content"] = text
        return payload

    async def _post_message(self, payload: dict[str, Any]) -> str | None:
        url = f"{self._base_url().rstrip('/')}/messages/send"
        try:
            async with httpx.AsyncClient(timeout=20) as client:
                response = await client.post(url, headers=self._headers(), json=payload)
        except httpx.HTTPError as exc:
            retryable = isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout))
            message = f"Koneksi API.co.id gagal: {type(exc).__name__}"
            if not retryable:
                message += "; status pengiriman belum diketahui, verifikasi sebelum mengulang"
            raise ApiCoIdError(message, retryable=retryable) from exc
        if response.status_code == 404 and "customer not found" in response.text.lower():
            raise ApiCoIdError(
                "Nomor belum terdaftar di sesi 24 jam API.co.id (butuh template Meta APPROVED)",
                retryable=False,
                customer_not_found=True,
            )
        if response.status_code >= 400:
            retryable = response.status_code == 429 or response.status_code >= 500
            raise ApiCoIdError(f"API.co.id mengembalikan HTTP {response.status_code}", retryable=retryable)
        try:
            body = response.json()
        except ValueError as exc:
            raise ApiCoIdError("Respons API.co.id bukan JSON; status pengiriman perlu diverifikasi", retryable=False) from exc
        if not isinstance(body, dict) or body.get("success") is False:
            raise ApiCoIdError("API.co.id menolak pengiriman pesan", retryable=False)
        return extract_provider_message_id(body)

    async def send_text(
        self,
        phone: str,
        text: str,
        buttons: list[dict[str, str]] | None = None,
    ) -> str | None:
        if not self.enabled:
            raise ApiCoIdError("Integrasi API.co.id belum dikonfigurasi", retryable=False)
        phone = normalize_phone(phone)
        return await self._post_message(self._payload(phone, text, buttons))

    async def send_template(
        self,
        phone: str,
        template_name: str,
        parameters: list[str] | None = None,
        language_code: str = "id",
    ) -> str | None:
        if not self.enabled:
            raise ApiCoIdError("Integrasi API.co.id belum dikonfigurasi", retryable=False)
        phone = normalize_phone(phone)
        payload: dict[str, Any] = {
            "phone_number": phone,
            "channel": "whatsapp",
            "message_type": "template",
            "template": {
                "name": template_name.strip(),
                "language": {"code": language_code},
                "components": (
                    [{"type": "body", "parameters": [{"type": "text", "text": str(p)} for p in parameters]}]
                    if parameters
                    else []
                ),
            },
        }
        phone_number_id = (
            self.settings.apico_id_phone_number_id
            if self.phone_number_id_override is None
            else self.phone_number_id_override
        )
        if phone_number_id:
            payload["whatsapp_phone_number_id"] = phone_number_id
        return await self._post_message(payload)
