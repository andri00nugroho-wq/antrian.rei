import pytest
from pydantic import ValidationError

from app.config import Settings


def settings_with(**overrides):
    values = {
        "secret_key": "configuration-test-secret-with-at-least-32-characters",
        "environment": "development",
        "admin_email": "",
        "admin_password": "",
        "dial_api_enabled": False,
        "dial_id_webhook_secret": "",
        "_env_file": None,
    }
    values.update(overrides)
    return Settings(**values)


def test_dial_api_requires_complete_configuration() -> None:
    with pytest.raises(ValidationError, match="Dial.id API"):
        settings_with(dial_api_enabled=True)


def test_admin_credentials_must_be_supplied_together() -> None:
    with pytest.raises(ValidationError, match="diisi bersama"):
        settings_with(admin_email="admin@example.test")


def test_production_public_url_requires_https() -> None:
    with pytest.raises(ValidationError, match="HTTPS"):
        settings_with(
            environment="production",
            public_base_url="http://queue.example.test",
        )


def test_production_does_not_require_dial_secret_when_integration_is_disabled() -> None:
    settings = settings_with(environment="production", public_base_url="https://queue.example.test")

    assert not settings.dial_api_enabled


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
