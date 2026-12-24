"""Security utilities."""

import asyncio
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, TypedDict, cast

import bcrypt
import jwt
import pyotp
from typing_extensions import Required

from app.core.config import settings

EmailTokenPurpose = Literal[
    "email_verify",
    "password_reset",
    "twofa_disable",
    "email_change_confirm",
    "email_change_cancel",
]

EMAIL_TOKEN_ISSUER = "qualis"
EMAIL_TOKEN_AUDIENCE = "auth-email"


class EmailTokenPayload(TypedDict, total=False):
    sub: Required[str]
    purpose: Required[EmailTokenPurpose]
    iss: Required[str]
    aud: Required[str]
    exp: Required[int]
    iat: Required[int]
    jti: Required[str]
    pwa: int  # password_reset only
    new_email: str  # email_change_confirm only — anti-tamper anchor


def verify_password(plain_password: str, hashed_password: str) -> bool:
    """Verify a plain password against a hashed password."""
    try:
        return bcrypt.checkpw(
            plain_password.encode("utf-8"), hashed_password.encode("utf-8")
        )
    except ValueError:
        return False


def get_password_hash(password: str) -> str:
    """Hash a password using bcrypt."""
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


async def verify_password_async(plain_password: str, hashed_password: str) -> bool:
    """``verify_password`` in a worker thread (bcrypt releases the GIL)."""
    return await asyncio.to_thread(verify_password, plain_password, hashed_password)


async def get_password_hash_async(password: str) -> str:
    """``get_password_hash`` in a worker thread (bcrypt releases the GIL)."""
    return await asyncio.to_thread(get_password_hash, password)


def create_access_token(
    subject: str | object, expires_delta: timedelta | None = None
) -> str:
    """Create a JWT access token.

    The token carries an ``iat`` (issued-at) claim used by
    ``dependencies.get_current_user`` to invalidate sessions after a
    password change. ``iat`` is compared at decode time against the
    user's current ``password_changed_at``: tokens issued before the
    rotation are rejected (F-03-010).
    """
    now = datetime.now(timezone.utc)
    if expires_delta:
        expire = now + expires_delta
    else:
        expire = now + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)

    to_encode = {
        "exp": expire,
        "iat": int(now.timestamp()),
        "sub": str(subject),
    }
    encoded_jwt = jwt.encode(
        to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM
    )
    return encoded_jwt


def create_invitation_token(
    email: str,
    role: str,
    study_id: int | None = None,
    project_id: int | None = None,
    expires_delta: timedelta | None = None,
) -> str:
    """Create a JWT invitation token."""
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(days=7)  # Default 7 days

    to_encode = {
        "exp": expire,
        "sub": email,
        "role": role,
        "type": "invitation",
        "jti": secrets.token_urlsafe(16),  # consumed on first use
    }
    if study_id:
        to_encode["study_id"] = study_id
    if project_id:
        to_encode["project_id"] = project_id
    encoded_jwt = jwt.encode(
        to_encode, settings.SECRET_KEY, algorithm=settings.ALGORITHM
    )
    return encoded_jwt


def decode_access_token(token: str) -> dict[str, Any]:  # type: ignore[explicit-any]
    """Decode + validate an access JWT minted by ``create_access_token``.

    Centralises the access-token decode path so the clock-skew leeway
    (``settings.JWT_LEEWAY_SECONDS``, F-03-012) is applied uniformly.
    Callers (currently ``dependencies.get_current_user``) layer their
    own checks on top — sub presence, ``iat`` vs ``password_changed_at``
    (F-03-010), etc. The return type is `dict[str, Any]` for the same
    reason as ``decode_invitation_token``: JWT payloads carry untyped
    wire data and callers downcast individual fields.
    """
    payload: dict[str, Any] = jwt.decode(  # type: ignore[explicit-any]
        token,
        settings.SECRET_KEY,
        algorithms=[settings.ALGORITHM],
        leeway=settings.JWT_LEEWAY_SECONDS,
    )
    # Invitation (type) and email-flow (aud) tokens also carry sub=email.
    if "type" in payload or "aud" in payload:
        raise jwt.InvalidTokenError("not an access token")
    return payload


def decode_invitation_token(token: str) -> dict[str, Any]:  # type: ignore[explicit-any]
    """Decode and validate an invitation token.

    The return type is `dict[str, Any]` because JWT payloads carry
    untyped wire data; callers downcast individual fields. Using
    `Any` here is a deliberate exception to the strict module rule.
    """
    payload = jwt.decode(
        token,
        settings.SECRET_KEY,
        algorithms=[settings.ALGORITHM],
        leeway=settings.JWT_LEEWAY_SECONDS,
    )
    if payload.get("type") != "invitation":
        raise jwt.InvalidTokenError("Not an invitation token")
    # Tokens minted before single-use invitations carry no jti: resend them.
    if not payload.get("jti"):
        raise jwt.InvalidTokenError("invitation_expired")
    return payload


def create_email_token(
    email: str,
    purpose: EmailTokenPurpose,
    expires_delta: timedelta,
    password_changed_at: datetime | None = None,
    new_email: str | None = None,
) -> str:
    """Issue a signed JWT for one of the link-based auth-email flows.

    For purpose='password_reset', password_changed_at is REQUIRED — its
    epoch-second value is encoded as `pwa` claim and re-validated at
    consume time as replay defense (a rotated password kills the token).

    For purpose='email_change_confirm', new_email is REQUIRED — the
    requested target address is anchored in the token so an attacker
    who exfiltrates the link cannot redirect the swap to a different
    address. The router cross-checks this claim against the user's
    current ``pending_email`` at consume time (F-03-011).
    """
    if purpose == "password_reset" and password_changed_at is None:
        raise ValueError(
            "password_reset token requires password_changed_at for replay defense"
        )
    if purpose == "email_change_confirm" and new_email is None:
        raise ValueError("email_change_confirm token requires new_email anchor")

    now = datetime.now(tz=timezone.utc)
    payload: dict[str, Any] = {  # type: ignore[explicit-any]
        "sub": email,
        "purpose": purpose,
        "iss": EMAIL_TOKEN_ISSUER,
        "aud": EMAIL_TOKEN_AUDIENCE,
        "iat": int(now.timestamp()),
        "exp": int((now + expires_delta).timestamp()),
        "jti": secrets.token_urlsafe(16),
    }
    if password_changed_at is not None:
        payload["pwa"] = int(password_changed_at.timestamp() * 1_000_000)
    if new_email is not None:
        payload["new_email"] = new_email

    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def decode_email_token(
    token: str, expected_purpose: EmailTokenPurpose
) -> EmailTokenPayload:
    """Decode + validate an auth-email JWT. Raises ValueError on any failure.

    Applies ``settings.JWT_LEEWAY_SECONDS`` of clock-skew tolerance on
    both ``exp`` and ``iat`` (F-03-012).
    """
    try:
        raw = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            audience=EMAIL_TOKEN_AUDIENCE,
            issuer=EMAIL_TOKEN_ISSUER,
            leeway=settings.JWT_LEEWAY_SECONDS,
        )
    except jwt.ExpiredSignatureError as e:
        raise ValueError("token expired") from e
    except jwt.InvalidTokenError as e:
        raise ValueError(f"token invalid: {e}") from e

    if raw.get("purpose") != expected_purpose:
        raise ValueError(
            f"purpose mismatch: expected {expected_purpose}, got {raw.get('purpose')!r}"
        )

    return cast(EmailTokenPayload, raw)


def generate_totp_secret() -> str:
    """Generate a new TOTP secret."""
    return pyotp.random_base32()


def get_totp_uri(email: str, secret: str) -> str:
    """Generate a TOTP provisioning URI for QR codes."""
    return pyotp.totp.TOTP(secret).provisioning_uri(name=email, issuer_name="Qualis")


def verify_totp_token(secret: str, token: str) -> int | None:
    """The 30-second step a TOTP code belongs to, or None if the code is wrong.

    The step, not the typed text, is what tells a spent code: pyotp also accepts
    other writings of the same digits.
    """
    try:
        return pyotp.TOTP(secret).verify_and_get_timecode(token, valid_window=1)
    except pyotp.OTPVerificationError:
        return None
