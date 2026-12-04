"""Runtime configuration — all values from the environment, nothing hardcoded."""
from __future__ import annotations

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # protected_namespaces=() so fields may start with "model_" (pydantic reserves that prefix).
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", protected_namespaces=()
    )

    # Server
    appforge_host: str = "0.0.0.0"
    appforge_port: int = 8090
    session_secret: str = "dev-insecure-change-me"
    public_base_url: str = "http://localhost:8090"
    # A SEPARATE origin for the untrusted, model-generated previews. When set (and DNS/routing points this
    # host at the app), a preview served on THIS host runs with its OWN usable localStorage while staying
    # cross-origin from the App Forge API — the API session cookies are unreachable, so the untrusted app
    # cannot make cookie-authenticated requests. Blank => previews fall back to an opaque-origin sandbox on
    # the API origin (safe, but the generated app's localStorage does not work), so configure this to make
    # the advertised preview fully functional.
    preview_base_url: str = ""

    # Database
    database_url: str = "sqlite:///./data/appforge.db"

    # Stripe ($500/mo; same account as Ronin Lead Engine, separate Price)
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    stripe_price_id: str = ""
    stripe_portal_config_id: str = ""

    # Planner model server (OpenAI-compatible: Ollama / vLLM)
    model_base_url: str = ""
    model_api_key: str = ""
    model_name: str = "qwen3-coder"

    # Backend-as-a-Service
    supabase_url: str = ""
    supabase_service_key: str = ""
    pocketbase_url: str = ""
    pocketbase_admin_email: str = ""
    pocketbase_admin_password: str = ""

    # Operator access — a secret code that unlocks the paywall for the owner (blank => disabled)
    admin_unlock_code: str = ""
    # Allow booting with the built-in placeholder session secret (LOCAL DEV ONLY)
    allow_insecure_secret: bool = False
    # Public self-service activation without payment — MUST stay false in production
    enable_dev_activate: bool = False

    # Codegen + deploy
    codegen_engine: str = "builtin"
    openhands_url: str = ""
    coolify_url: str = ""
    coolify_token: str = ""
    coolify_project_id: str = ""

    @property
    def stripe_enabled(self) -> bool:
        # Price is optional now — pricing can be set from the admin login (Stripe price_data).
        # BOTH the secret key AND the fulfillment webhook secret are required: without the webhook
        # secret /webhook returns billing_not_configured and never grants the entitlement, so the
        # customer would pay and get nothing. Don't offer Checkout unless fulfillment can succeed.
        return bool(self.stripe_secret_key and self.stripe_webhook_secret)

    @property
    def model_enabled(self) -> bool:
        return bool(self.model_base_url)

    @property
    def baas(self) -> str:
        if self.supabase_url and self.supabase_service_key:
            return "supabase"
        if self.pocketbase_url:
            return "pocketbase"
        return ""

    @property
    def coolify_enabled(self) -> bool:
        return bool(self.coolify_url and self.coolify_token)


@lru_cache
def get_settings() -> Settings:
    return Settings()
