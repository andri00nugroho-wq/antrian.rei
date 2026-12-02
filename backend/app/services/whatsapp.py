import re
from typing import Any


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
