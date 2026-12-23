"""What /api/token answers when it says no, and which passwords are accepted at all."""

import bcrypt
import pyotp
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ConsumedEmailToken, User
from app.utils.security import create_email_token

TOO_LONG = "é" * 36 + "a"  # 37 characters, 73 bytes


async def _login(client: AsyncClient, email: str, password: str, code: str = ""):
    return await client.post(
        "/api/token",
        data={"username": email, "password": password},
        headers={"x-totp-token": code} if code else {},
    )


@pytest.mark.asyncio
async def test_deactivated_account_is_told_so(
    client: AsyncClient, db: AsyncSession, regular_user: User
) -> None:
    regular_user.is_active = False
    await db.commit()

    r = await _login(client, regular_user.email, "regular-pw")
    assert r.status_code == 403
    assert r.json()["message"] == "account_inactive"
    await db.refresh(regular_user)
    assert regular_user.last_login_at is None

    # Only the holder of the password learns it.
    r = await _login(client, regular_user.email, "WRONG")
    assert r.status_code == 401
    assert r.json()["message"] == "Incorrect username or password"


@pytest.mark.asyncio
async def test_long_password_is_refused_cleanly_when_chosen(
    client: AsyncClient,
    db: AsyncSession,
    regular_user: User,
    regular_user_token: str,
    study_factory,
    project_factory,
) -> None:
    from datetime import timedelta

    headers = {"Authorization": f"Bearer {regular_user_token}"}
    project = await project_factory(owner=regular_user)
    study = await study_factory(project=project, owner=regular_user)
    reset = create_email_token(
        email=regular_user.email,
        purpose="password_reset",
        expires_delta=timedelta(hours=1),
        password_changed_at=regular_user.password_changed_at,
    )
    answers = {
        "register": await client.post(
            "/api/register", json={"email": "long@example.org", "password": TOO_LONG}
        ),
        "change": await client.post(
            "/api/me/password",
            json={"current_password": "regular-pw", "new_password": TOO_LONG},
            headers=headers,
        ),
        "reset": await client.post(
            "/api/password/reset/confirm",
            json={"token": reset, "new_password": TOO_LONG},
        ),
        "study": await client.patch(
            f"/api/admin/studies/{study.slug}",
            json={"access_password": TOO_LONG},
            headers={**headers, "X-Project-ID": str(project.id)},
        ),
    }
    assert {k: r.status_code for k, r in answers.items()} == dict.fromkeys(answers, 422)
    for r in answers.values():
        assert "at most 72 bytes" in r.text
        assert TOO_LONG not in r.text


@pytest.mark.asyncio
async def test_old_long_password_is_refused_then_can_be_reset(
    client: AsyncClient, db: AsyncSession, regular_user: User
) -> None:
    """Older bcrypt cut the password at 72 bytes and kept the account."""
    from datetime import timedelta

    regular_user.hashed_password = bcrypt.hashpw(
        TOO_LONG.encode()[:72], bcrypt.gensalt(4)
    ).decode()
    await db.commit()
    assert (await _login(client, regular_user.email, TOO_LONG)).status_code == 401

    reset = create_email_token(
        email=regular_user.email,
        purpose="password_reset",
        expires_delta=timedelta(hours=1),
        password_changed_at=regular_user.password_changed_at,
    )
    r = await client.post(
        "/api/password/reset/confirm",
        json={"token": reset, "new_password": "a-shorter-one"},
    )
    assert r.status_code == 200, r.text
    assert (
        await _login(client, regular_user.email, "a-shorter-one")
    ).status_code == 200


@pytest.mark.asyncio
async def test_totp_code_works_once(
    client: AsyncClient, db: AsyncSession, totp_user: User
) -> None:
    email = totp_user.email
    code = pyotp.TOTP("JBSWY3DPEHPK3PXP").now()

    # Refused for another reason: the code is not spent.
    assert (await _login(client, email, "WRONG", code)).status_code == 401
    assert (await _login(client, email, "totp-pw", code)).status_code == 200

    r = await _login(client, email, "totp-pw", code)
    assert r.status_code == 401
    assert r.json()["message"] == "invalid_2fa"

    spent = (await db.execute(select(ConsumedEmailToken))).scalars().all()
    assert [t.purpose for t in spent] == ["totp"]
    assert code not in spent[0].jti


@pytest.mark.asyncio
async def test_a_spent_code_written_otherwise_is_still_spent(
    client: AsyncClient, totp_user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    """pyotp reads \u00b9 as 1: the same code must not pass twice."""
    monkeypatch.setattr(pyotp.TOTP, "generate_otp", lambda self, counter: "111111")
    email = totp_user.email
    assert (await _login(client, email, "totp-pw", "111111")).status_code == 200
    r = await client.post(
        "/api/token",
        data={"username": email, "password": "totp-pw"},
        headers={b"x-totp-token": "11111\u00b9".encode("latin-1")},
    )
    assert r.status_code == 401
