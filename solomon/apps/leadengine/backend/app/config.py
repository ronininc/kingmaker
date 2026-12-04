"""Runtime configuration — all values come from the environment, nothing is hardcoded."""
from __future__ import annotations

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Server
    leadengine_host: str = "0.0.0.0"
    leadengine_port: int = 8830
    session_secret: str = "dev-insecure-change-me"
    public_base_url: str = "http://localhost:8830"

    # Database
    database_url: str = "sqlite:///./data/leadengine.db"

    # Stripe
    stripe_secret_key: str = ""
    stripe_webhook_secret: str = ""
    stripe_price_id: str = ""
    stripe_portal_config_id: str = ""

    # Enrichment endpoints
    overpass_url: str = "https://overpass-api.de/api/interpreter"
    nominatim_url: str = "https://nominatim.openstreetmap.org"
    osm_contact: str = "leads@ronininc.org"
    # Residential (real-estate) seed — Maricopa County Assessor public ArcGIS parcel query (free, public records)
    assessor_query_url: str = (
        "https://gis.mcassessor.maricopa.gov/arcgis/rest/services/"
        "MaricopaDynamicQueryService/MapServer/3/query"
    )

    # Operator access — a secret code that unlocks the paywall for the owner (blank => disabled)
    admin_unlock_code: str = ""
    # Allow booting with the built-in placeholder session secret (LOCAL DEV ONLY)
    allow_insecure_secret: bool = False
    # Public self-service activation without payment — MUST stay false in production
    enable_dev_activate: bool = False

    # Feature flags / limits
    enable_smtp_verify: bool = False
    reacher_url: str = ""
    enrich_top_n: int = 150
    final_lead_count: int = 100
    seed_target: int = 400

    @property
    def stripe_enabled(self) -> bool:
        # Price is optional now — pricing can be set from the admin login (Stripe price_data).
        # BOTH the secret key AND the fulfillment webhook secret are required: without the webhook
        # secret /webhook returns billing_not_configured and never grants the run credit, so the
        # customer would pay and get nothing. Don't offer Checkout unless fulfillment can succeed.
        return bool(self.stripe_secret_key and self.stripe_webhook_secret)


@lru_cache
def get_settings() -> Settings:
    return Settings()
