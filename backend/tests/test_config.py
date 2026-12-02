import pytest
from pydantic import ValidationError

from app.config import Settings


def settings_with(**overrides):
    values = {
        "secret_key": "configuration-test-secret-with-at-least-32-characters",
        "environment": "development",
        "admin_email": "",
        "admin_password": "",
        "apico_id_enabled": False,
        "apico_id_auth_token": "",
        "apico_id_wa_number": "",
        "apico_id_webhook_secret": "",
        "dial_id_webhook_secret": "",
        "_env_file": None,
    }
    values.update(overrides)
    return Settings(**values)


def test_apico_id_requires_complete_secure_configuration() -> None:
    with pytest.raises(ValidationError, match="APICO_ID_WEBHOOK_SECRET"):
        settings_with(apico_id_enabled=True)


def test_admin_credentials_must_be_supplied_together() -> None:
    with pytest.raises(ValidationError, match="diisi bersama"):
        settings_with(admin_email="admin@example.test")


def test_production_public_url_requires_https() -> None:
    with pytest.raises(ValidationError, match="HTTPS"):
        settings_with(
            environment="production",
            public_base_url="http://queue.example.test",
            apico_id_webhook_secret="configuration-test-webhook-secret",
        )


def test_production_does_not_require_apico_secret_when_integration_is_disabled() -> None:
    settings = settings_with(environment="production", public_base_url="https://queue.example.test")

    assert not settings.apico_id_enabled


def test_dial_id_webhook_secret_requires_at_least_32_characters() -> None:
    with pytest.raises(ValidationError, match="DIAL_WEBHOOK_SECRET"):
        settings_with(dial_id_webhook_secret="too-short")


def test_dial_webhook_secret_accepts_new_and_legacy_environment_names() -> None:
    secret = "configuration-test-webhook-secret"
    assert settings_with(DIAL_WEBHOOK_SECRET=secret).dial_id_webhook_secret.get_secret_value() == secret
    legacy_settings = Settings(
        secret_key="configuration-test-secret-with-at-least-32-characters",
        DIAL_ID_WEBHOOK_SECRET=secret,
        _env_file=None,
    )
    assert legacy_settings.dial_id_webhook_secret.get_secret_value() == secret
