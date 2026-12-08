"""Expose owner-only named staff and backup designation management."""

from typing import Annotated, Self

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, model_validator

from api.auth import Auth, require_capability
from domain.auth import DisplayName, SessionView, UserIdentity, Username
from domain.users import (
    create_staff,
    designate_backup,
    edit_staff,
    list_accounts,
)

router = APIRouter(prefix="/api/v1/users", tags=["Users"])
Owner = Annotated[SessionView, Depends(require_capability("manage_users"))]
Password = Annotated[str, Field(min_length=1, max_length=256)]


class AccountInput(BaseModel):
    """Reject attempts to supply unrecognized or privileged fields."""

    model_config = ConfigDict(extra="forbid")


class StaffCreate(AccountInput):
    """Describe a new staff account."""

    username: Username
    display_name: DisplayName
    password: Password
    active: bool = True


class StaffEdit(AccountInput):
    """Accept only explicitly provided, non-null staff updates."""

    username: Username | None = None
    display_name: DisplayName | None = None
    password: Password | None = None
    active: bool | None = None

    @model_validator(mode="after")
    def validate_updates(self) -> Self:
        """Distinguish omission from an invalid explicit null value."""
        if not self.model_fields_set or any(
            getattr(self, field) is None for field in self.model_fields_set
        ):
            raise ValueError("Supply at least one non-null staff field.")
        return self


class BackupDesignation(AccountInput):
    """Set an active staff assignee or explicitly revoke the designation."""

    user_id: Annotated[int, Field(gt=0, strict=True)] | None


class AccountList(BaseModel):
    """Return safe account details and the current backup assignment."""

    users: list[UserIdentity]
    backup_user_id: int | None


@router.get("", response_model=AccountList)
def list_users(owner: Owner, auth: Auth) -> AccountList:
    """List named accounts and the current backup approver."""
    users, backup = list_accounts(auth.database, owner.user.id)
    return AccountList(users=users, backup_user_id=backup)


@router.post("", status_code=201, response_model=UserIdentity)
def add_user(payload: StaffCreate, owner: Owner, auth: Auth) -> UserIdentity:
    """Create a staff-only account."""
    return create_staff(
        auth.database, owner.user.id, payload.username, payload.display_name,
        payload.password, payload.active,
        auth.settings.minimum_password_length,
        auth.now(),
    )


@router.put("/backup", response_model=BackupDesignation)
def set_backup(
    payload: BackupDesignation, owner: Owner, auth: Auth,
) -> BackupDesignation:
    """Set or revoke backup approval authority without changing roles."""
    designate_backup(auth.database, owner.user.id, payload.user_id, auth.now())
    return payload


@router.patch("/{id}", response_model=UserIdentity)
def patch_user(
    id: int, payload: StaffEdit, owner: Owner, auth: Auth,
) -> UserIdentity:
    """Edit a staff account without touching historical account references."""
    return edit_staff(
        auth.database, owner.user.id, id,
        payload.model_dump(exclude_unset=True),
        auth.settings.minimum_password_length, auth.now(),
    )
