"""Moving an account to another address: which addresses count as taken."""

from datetime import timedelta

import pytest
from httpx import AsyncClient

from app.models import User
from app.utils.security import create_email_token


def _confirm_token(user: User, new_email: str) -> str:
    return create_email_token(
        email=user.email,
        purpose="email_change_confirm",
        expires_delta=timedelta(hours=1),
        new_email=new_email,
    )


async def _park(db, user: User, new_email: str) -> str:
    user.pending_email = new_email
    await db.commit()
    return _confirm_token(user, new_email)


@pytest.mark.asyncio
async def test_an_address_taken_in_another_case_is_refused(
    client: AsyncClient, db, user_factory
) -> None:
    await user_factory(email="taken@example.org")
    user = await user_factory(email="mover@example.org")
    token = await _park(db, user, "Taken@example.org")

    r = await client.post("/api/email-change/confirm", json={"token": token})

    assert r.status_code == 409, r.text
    assert r.json()["message"] == "email_already_registered"
    await db.refresh(user)
    assert user.email == "mover@example.org"


@pytest.mark.asyncio
async def test_one_can_change_the_case_of_ones_own_address(
    client: AsyncClient, db, user_factory
) -> None:
    user = await user_factory(email="Ana@example.org")
    token = await _park(db, user, "ana@example.org")

    r = await client.post("/api/email-change/confirm", json={"token": token})

    assert r.status_code == 200, r.text
    await db.refresh(user)
    assert user.email == "ana@example.org"


@pytest.mark.asyncio
async def test_cancel_after_confirm_says_it_is_too_late(
    client: AsyncClient, db, user_factory
) -> None:
    user = await user_factory(email="old@example.org")
    cancel = create_email_token(
        email=user.email,
        purpose="email_change_cancel",
        expires_delta=timedelta(hours=1),
    )
    await _park(db, user, "new@example.org")

    # While nothing is confirmed, cancelling works, and works again.
    for _ in range(2):
        r = await client.post("/api/email-change/cancel", json={"token": cancel})
        assert r.status_code == 200, r.text

    confirm = await _park(db, user, "new@example.org")
    r = await client.post("/api/email-change/confirm", json={"token": confirm})
    assert r.status_code == 200, r.text

    r = await client.post("/api/email-change/cancel", json={"token": cancel})
    assert r.status_code == 410, r.text
    assert r.json()["message"] == "email_change_already_confirmed"
