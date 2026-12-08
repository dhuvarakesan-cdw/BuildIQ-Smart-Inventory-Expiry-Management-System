"""Configure environment-specific local database storage."""

from pathlib import Path
from typing import Literal, Self

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Configure the service from INVENTORY-prefixed process variables."""

    model_config = SettingsConfigDict(env_prefix="INVENTORY_")

    environment: Literal["development", "rehearsal", "production"] = (
        "development"
    )
    database_root: Path | None = None
    docs_enabled: bool = False

    @model_validator(mode="after")
    def require_local_volume(self) -> Self:
        """Require an explicit absolute volume path outside development."""
        if self.environment != "development" and (
            self.database_root is None or not self.database_root.is_absolute()
        ):
            raise ValueError("Set an absolute INVENTORY_DATABASE_ROOT.")
        return self

    @property
    def database_path(self) -> Path:
        """Resolve the SQLite file without sharing it across environments."""
        default_root = Path(__file__).resolve().parents[1] / "data"
        root = self.database_root or default_root
        return root / self.environment / "inventory.sqlite3"
