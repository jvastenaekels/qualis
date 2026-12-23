"""User schemas."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from .common import NewPassword, validate_non_empty_string


class UserBase(BaseModel):
    """Base schema for users."""

    email: str
    full_name: str | None = Field(None, max_length=100)

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, v: str | None) -> str | None:
        return validate_non_empty_string(v)


class UserCreate(UserBase):
    """Schema for creating a new user."""

    password: NewPassword = Field(..., min_length=8)
    is_active: bool = True
    is_superuser: bool = False
    invitation_token: str | None = None


class UserRead(UserBase):
    """Schema for reading user details."""

    id: int
    is_active: bool
    is_superuser: bool
    is_totp_enabled: bool
    # F-03-011: requested-but-unconfirmed email-change destination,
    # NULL when no change is in flight. Frontend uses it to surface a
    # "Pending: <new>" hint and offer a "cancel" / "resend" action.
    pending_email: str | None = None
    model_config = ConfigDict(from_attributes=True)


class UserReadAdmin(UserRead):
    """Extended user read schema for superuser-only admin endpoints.

    Carries audit fields that we do NOT expose on the public /api/me path:
    superusers see them so they can audit account hygiene
    (last login, password age, email verification status).
    """

    email_verified_at: datetime | None = None
    password_changed_at: datetime
    last_login_at: datetime | None = None


class UserAdminUpdate(BaseModel):
    """PATCH payload for /api/admin/users/{id}.

    Each field is optional so superusers can change one flag at a time
    (e.g. demote without touching activation status). Email and password
    are deliberately absent: email goes through the user-driven
    /me email-change flow; password goes through force-password-reset.
    """

    is_active: bool | None = None
    is_superuser: bool | None = None
    full_name: str | None = Field(None, max_length=100)

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, v: str | None) -> str | None:
        return validate_non_empty_string(v)


class UserUpdate(BaseModel):
    """Schema for updating user profile."""

    email: str | None = None
    full_name: str | None = Field(None, max_length=100)

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, v: str | None) -> str | None:
        return validate_non_empty_string(v)


class UserCreateResponse(BaseModel):
    """Response from POST /api/register: the user + a verification flag."""

    user: UserRead
    requires_email_verification: bool

    model_config = ConfigDict(from_attributes=True)


class PasswordChange(BaseModel):
    """Schema for changing password."""

    current_password: str
    new_password: NewPassword = Field(..., min_length=8)


class PasswordConfirm(BaseModel):
    """Schema for confirming identity with current password."""

    current_password: str


class RecoveryLinkRequest(BaseModel):
    """Body for POST /api/admin/users/{id}/recovery-link."""

    kind: Literal["password_reset"]


class RecoveryLinkResponse(BaseModel):
    """A freshly-minted, never-persisted recovery link for out-of-band
    delivery when SMTP is not configured."""

    kind: Literal["password_reset"]
    url: str
    expires_at: datetime


class AccountInvitationCreate(BaseModel):
    """Body for POST /api/admin/users/invitations (superuser-only)."""

    email: EmailStr


class AccountInvitationLink(BaseModel):
    """A single-use registration link. The invitee picks the password."""

    invite_url: str
    expires_at: datetime


class AdminSetEmailRequest(BaseModel):
    """Body for POST /api/admin/users/{id}/set-email (superuser-only,
    SMTP-optional direct email swap)."""

    new_email: EmailStr
