"""One lookup for "the user behind this e-mail address".

routers/auth.py held ten copies of ``select(User).where(User.email == …)``
and dependencies.py an eleventh. They all mean the same thing; a future
change (case folding, a soft-delete filter) would have had eleven places
to miss.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from httpx import AsyncClient

from app.dependencies import user_by_email
from app.utils.security import create_access_token, create_email_token
from tests.conftest import TEST_EMAIL


@pytest.mark.asyncio
async def test_user_by_email_returns_the_user_or_none(db, test_user) -> None:
    assert (await user_by_email(db, TEST_EMAIL)) is not None
    assert (await user_by_email(db, TEST_EMAIL)).id == test_user.id  # type: ignore[union-attr]
    assert (await user_by_email(db, "nobody@example.org")) is None


@pytest.mark.asyncio
async def test_lookup_ignores_case_and_spaces(db, user_factory) -> None:
    ana = await user_factory(email="Ana@example.org")
    for typed in ("ana@example.org", "ANA@EXAMPLE.ORG", "  Ana@Example.org "):
        found = await user_by_email(db, typed)
        assert found is not None and found.id == ana.id


@pytest.mark.asyncio
async def test_exact_match_wins_over_a_case_twin(db, user_factory) -> None:
    older = await user_factory(email="Twin@example.org")
    newer = await user_factory(email="twin@example.org")
    for typed, owner in (
        ("Twin@example.org", older),
        ("twin@example.org", newer),
        ("TWIN@EXAMPLE.ORG", older),
    ):
        found = await user_by_email(db, typed)
        assert found is not None and found.id == owner.id


@pytest.mark.asyncio
async def test_a_session_never_moves_to_a_case_twin(
    client: AsyncClient, db, user_factory
) -> None:
    """A token names one stored address; a twin's account is someone else's."""
    leaving = await user_factory(email="Twin@example.org")
    await user_factory(email="twin@example.org")
    headers = {"Authorization": f"Bearer {create_access_token(leaving.email)}"}
    me = await client.get("/api/me", headers=headers)
    assert me.status_code == 200 and me.json()["email"] == "Twin@example.org"

    leaving.email = "moved@example.org"
    await db.commit()

    assert (await client.get("/api/me", headers=headers)).status_code == 401


@pytest.mark.asyncio
async def test_a_mailed_link_never_acts_on_a_case_twin(
    client: AsyncClient, db, user_factory
) -> None:
    leaving = await user_factory(email="Twin@example.org")
    twin = await user_factory(email="twin@example.org")
    twin.pending_email = "elsewhere@example.org"
    twin.is_totp_enabled = True
    links = {
        purpose: create_email_token(
            email=leaving.email, purpose=purpose, expires_delta=timedelta(hours=1)
        )
        for purpose in ("email_change_cancel", "twofa_disable")
    }
    leaving.email = "moved@example.org"
    await db.commit()

    r = await client.post(
        "/api/email-change/cancel", json={"token": links["email_change_cancel"]}
    )
    assert r.status_code == 410, r.text
    r = await client.post(
        "/api/2fa/disable/confirm", json={"token": links["twofa_disable"]}
    )
    assert r.status_code == 200, r.text
    await db.refresh(twin)
    assert twin.pending_email == "elsewhere@example.org"
    assert twin.is_totp_enabled is True


def test_auth_router_has_no_inline_copy_left() -> None:
    from pathlib import Path

    src = (
        Path(__file__).resolve().parents[2] / "app" / "routers" / "auth.py"
    ).read_text(encoding="utf-8")
    assert "select(User)" not in src
