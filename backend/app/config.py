from __future__ import annotations

import re
from functools import lru_cache

from pydantic import AliasChoices, EmailStr, Field, SecretStr, TypeAdapter, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", case_sensitive=False)

    app_name: str = "Sistem Antrian"
    environment: str = "development"
    database_url: str = "postgresql+asyncpg://antrian:antrian@localhost:5432/antrian"
    redis_url: str = "redis://localhost:6379/0"
    secret_key: SecretStr
    cors_origins: str = "http://localhost:3000"
    access_token_minutes: int = 480

    admin_email: str = ""
    admin_password: SecretStr = SecretStr("")

    apico_id_enabled: bool = False
    apico_id_api_base_url: str = "https://chat.api.co.id/api/v1/public"
    apico_id_auth_token: SecretStr = SecretStr("")
    apico_id_wa_number: str = ""
    apico_id_phone_number_id: str = ""
    apico_id_webhook_secret: SecretStr = SecretStr("")
    dial_id_webhook_secret: SecretStr = Field(
        default=SecretStr(""),
        validation_alias=AliasChoices(
            "DIAL_WEBHOOK_SECRET",
            "DIAL_ID_WEBHOOK_SECRET",
            "dial_id_webhook_secret",
        ),
    )
    rei_branch_api_url: str = "https://rei-api.rajaemas.dev/api/branches.php"
    rei_branch_api_key: SecretStr = SecretStr("")
    public_base_url: str = "http://localhost:3000"
    tracking_base_url: str = ""
    business_timezone: str = "Asia/Jakarta"

    @property
    def effective_tracking_base_url(self) -> str:
        return (self.tracking_base_url or self.public_base_url).rstrip("/")
    media_dir: str = ""
    media_max_bytes: int = 104_857_600

    @field_validator("media_max_bytes")
    @classmethod
    def validate_media_size(cls, value: int) -> int:
        if not 1_048_576 <= value <= 524_288_000:
            raise ValueError("MEDIA_MAX_BYTES harus antara 1 MB dan 500 MB")
        return value

    @field_validator("secret_key")
    @classmethod
    def validate_secret_key(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value()) < 32:
            raise ValueError("SECRET_KEY harus minimal 32 karakter")
        return value

    @field_validator("apico_id_wa_number")
    @classmethod
    def normalize_whatsapp_number(cls, value: str) -> str:
        digits = re.sub(r"\D", "", value)
        if digits.startswith("0"):
            digits = "62" + digits[1:]
        if digits and (len(digits) < 10 or not digits.startswith("62")):
            raise ValueError("APICO_ID_WA_NUMBER harus menggunakan format nomor Indonesia")
        return digits

    @field_validator("database_url")
    @classmethod
    def normalize_database_url(cls, value: str) -> str:
        if value.startswith("postgresql://"):
            return value.replace("postgresql://", "postgresql+asyncpg://", 1)
        if value.startswith("postgresql+psycopg://"):
            return value.replace("postgresql+psycopg://", "postgresql+asyncpg://", 1)
        if value.startswith("sqlite://") and "+aiosqlite" not in value:
            return value.replace("sqlite://", "sqlite+aiosqlite://", 1)
        return value

    @model_validator(mode="after")
    def validate_configuration(self) -> Settings:
        if bool(self.admin_email) != bool(self.admin_password.get_secret_value()):
            raise ValueError("ADMIN_EMAIL dan ADMIN_PASSWORD harus diisi bersama")
        if self.admin_email:
            TypeAdapter(EmailStr).validate_python(self.admin_email)
        if self.admin_password and len(self.admin_password.get_secret_value()) < 10:
            raise ValueError("ADMIN_PASSWORD minimal 10 karakter")
        dial_id_secret = self.dial_id_webhook_secret.get_secret_value()
        if dial_id_secret and len(dial_id_secret) < 32:
            raise ValueError("DIAL_WEBHOOK_SECRET minimal 32 karakter")
        if self.apico_id_enabled:
            missing = [
                name
                for name, value in (
                    ("APICO_ID_API_BASE_URL", self.apico_id_api_base_url),
                    ("APICO_ID_AUTH_TOKEN", self.apico_id_auth_token.get_secret_value()),
                    ("APICO_ID_WA_NUMBER", self.apico_id_wa_number),
                    ("APICO_ID_WEBHOOK_SECRET", self.apico_id_webhook_secret.get_secret_value()),
                )
                if not value
            ]
            if missing:
                raise ValueError(f"Konfigurasi API.co.id belum lengkap: {', '.join(missing)}")
            if len(self.apico_id_webhook_secret.get_secret_value()) < 16:
                raise ValueError("APICO_ID_WEBHOOK_SECRET minimal 16 karakter")
            if self.environment == "production" and not self.apico_id_api_base_url.startswith("https://"):
                raise ValueError("APICO_ID_API_BASE_URL production harus menggunakan HTTPS")
        if self.environment == "production" and len(self.apico_id_webhook_secret.get_secret_value()) < 16:
            raise ValueError("APICO_ID_WEBHOOK_SECRET minimal 16 karakter untuk production")
        if self.environment == "production" and not self.public_base_url.startswith("https://"):
            if not self.public_base_url.startswith(("http://localhost", "http://127.0.0.1")):
                raise ValueError("PUBLIC_BASE_URL production harus menggunakan HTTPS")
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def jwt_secret(self) -> str:
        return self.secret_key.get_secret_value()


@lru_cache
def get_settings() -> Settings:
    return Settings()
