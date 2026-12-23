"""Memo entry CRUD via MemoService (+ API-level smoke/permission tests)."""
from __future__ import annotations

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import MemoParentType
from app.services.memo_service import MemoService

pytestmark = pytest.mark.asyncio


async def test_add_entry_appends_at_end(
    db: AsyncSession, seed_concourse_id: int, seed_user_id: int
) -> None:
    """A new entry created without explicit position lands after existing entries."""
    e1 = await MemoService.add_entry(
        db,
        parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id,
        title="First",
        body="first body",
        user_id=seed_user_id,
    )
    e2 = await MemoService.add_entry(
        db,
        parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id,
        title="Second",
        body="second body",
        user_id=seed_user_id,
    )
    assert e1.position == 10
    assert e2.position == 20  # sparse, +10


async def test_add_entry_explicit_position_inserts_between(
    db: AsyncSession, seed_concourse_id: int, seed_user_id: int
) -> None:
    await MemoService.add_entry(
        db, parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id, title="A", user_id=seed_user_id,
    )
    await MemoService.add_entry(
        db, parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id, title="C", user_id=seed_user_id,
    )
    middle = await MemoService.add_entry(
        db, parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id, title="B", body="", position=15,
        user_id=seed_user_id,
    )
    assert middle.position == 15


async def test_update_entry_sets_last_edited_by(
    db: AsyncSession, seed_concourse_id: int,
    seed_user_id: int, seed_other_user_id: int,
) -> None:
    e = await MemoService.add_entry(
        db, parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id, title="t", user_id=seed_user_id,
    )
    updated = await MemoService.update_entry(
        db, entry_id=e.id, title="t2", user_id=seed_other_user_id,
    )
    assert updated.title == "t2"
    assert updated.created_by == seed_user_id
    assert updated.last_edited_by == seed_other_user_id


async def test_delete_entry_cascades_to_comments(
    db: AsyncSession, seed_concourse_id: int, seed_user_id: int,
) -> None:
    """Service-level cascade: delete_entry removes the entry. The
    SQLAlchemy `cascade='all, delete-orphan'` on MemoEntry.comments
    ensures comments go with it. We exercise the path here even
    though we don't seed any comments yet (T5 will add comment
    methods)."""
    e = await MemoService.add_entry(
        db, parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id, title="t", user_id=seed_user_id,
    )
    await MemoService.delete_entry(db, entry_id=e.id)
    memo = await MemoService.get_memo(
        db, parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id,
    )
    assert memo.entries == []


# ---------------------------------------------------------------------------
# API-level smoke + permission tests
# ---------------------------------------------------------------------------


async def test_get_concourse_memo_endpoint_returns_empty_for_fresh(
    client: AsyncClient,
    seed_concourse_id: int,
    auth_headers_for_seed_user: dict[str, str],
) -> None:
    response = await client.get(
        f"/api/admin/concourses/{seed_concourse_id}/memo",
        headers=auth_headers_for_seed_user,
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["entries"] == []
    assert payload["parent_type"] == "concourse"


async def test_create_concourse_entry_endpoint(
    client: AsyncClient,
    seed_concourse_id: int,
    auth_headers_for_seed_user: dict[str, str],
) -> None:
    response = await client.post(
        f"/api/admin/concourses/{seed_concourse_id}/memo/entries",
        json={"title": "First entry", "body": "rationale"},
        headers=auth_headers_for_seed_user,
    )
    assert response.status_code == 201
    payload = response.json()
    assert payload["title"] == "First entry"
    assert payload["position"] == 10
    assert payload["comments"] == []


async def test_viewer_cannot_create_entry(
    client: AsyncClient,
    seed_concourse_id: int,
    auth_headers_for_viewer: dict[str, str],
) -> None:
    response = await client.post(
        f"/api/admin/concourses/{seed_concourse_id}/memo/entries",
        json={"title": "denied", "body": ""},
        headers=auth_headers_for_viewer,
    )
    assert response.status_code == 403


async def test_viewer_can_post_comment(
    client: AsyncClient,
    seed_entry_id: int,
    auth_headers_for_viewer: dict[str, str],
) -> None:
    response = await client.post(
        f"/api/admin/memo-entries/{seed_entry_id}/comments",
        json={"body": "viewer-input", "mentions": []},
        headers=auth_headers_for_viewer,
    )
    assert response.status_code == 201


async def test_get_templates_for_concourse(
    client: AsyncClient,
    auth_headers_for_seed_user: dict[str, str],
) -> None:
    response = await client.get(
        "/api/admin/memo/templates?parent_type=concourse",
        headers=auth_headers_for_seed_user,
    )
    assert response.status_code == 200
    titles = [t["title"] for t in response.json()]
    assert "Sources canvassed" in titles
    assert "Voices excluded" in titles


async def test_post_comment_rejects_non_member_mention(
    client: AsyncClient,
    seed_entry_id: int,
    auth_headers_for_seed_user: dict[str, str],
) -> None:
    """Mentioning a user who is not a project member returns 400."""
    response = await client.post(
        f"/api/admin/memo-entries/{seed_entry_id}/comments",
        json={"body": "ping non-member", "mentions": [99999]},
        headers=auth_headers_for_seed_user,
    )
    assert response.status_code == 400
    assert "not project members" in response.json()["message"]


async def test_concourse_unread_count(
    client: AsyncClient,
    seed_concourse_id: int,
    seed_other_user_id: int,
    seed_entry_id: int,
    auth_headers_for_seed_user: dict[str, str],
    db: AsyncSession,
) -> None:
    """Comments by other users newer than `since` count; own comments don't."""
    # Post a comment from seed_other_user_id (the "remote" author)
    await MemoService.add_comment(
        db,
        entry_id=seed_entry_id,
        user_id=seed_other_user_id,
        body="hello from other user",
        mentions=[],
    )

    # Query unread since epoch from the seed_user's perspective
    response = await client.get(
        f"/api/admin/concourses/{seed_concourse_id}/memo/unread?since=1970-01-01T00:00:00Z",
        headers=auth_headers_for_seed_user,
    )
    assert response.status_code == 200
    assert response.json() >= 1


async def test_unread_excludes_own_comments(
    client: AsyncClient,
    seed_concourse_id: int,
    seed_user_id: int,
    seed_entry_id: int,
    auth_headers_for_seed_user: dict[str, str],
    db: AsyncSession,
) -> None:
    """Comments authored by the requesting user do not count as unread."""
    # Post a comment as the SAME user who is making the request
    await MemoService.add_comment(
        db,
        entry_id=seed_entry_id,
        user_id=seed_user_id,
        body="my own thought",
        mentions=[],
    )

    response = await client.get(
        f"/api/admin/concourses/{seed_concourse_id}/memo/unread?since=1970-01-01T00:00:00Z",
        headers=auth_headers_for_seed_user,
    )
    assert response.status_code == 200
    # Own comments must not be counted
    assert response.json() == 0


async def test_stale_memo_edit_is_refused(
    client: AsyncClient,
    db: AsyncSession,
    seed_concourse_id: int,
    auth_headers_for_seed_user: dict[str, str],
    seed_other_user_id: int,
) -> None:
    created = await client.post(
        f"/api/admin/concourses/{seed_concourse_id}/memo/entries",
        json={"title": "Sources", "body": "first"},
        headers=auth_headers_for_seed_user,
    )
    assert created.status_code == 201, created.text
    entry = created.json()
    url = f"/api/admin/memo-entries/{entry['id']}"

    async def save(body: str, **expected: str):
        return await client.patch(
            url, json={"body": body, **expected}, headers=auth_headers_for_seed_user
        )

    # Someone else saves meanwhile.
    await MemoService.update_entry(
        db, entry_id=entry["id"], user_id=seed_other_user_id, body="theirs"
    )
    stale = await save("mine", expected_updated_at=entry["updated_at"])
    assert stale.status_code == 409, stale.text
    assert stale.json()["message"] == "memo_entry_changed"
    theirs = stale.json()["details"]["server_state"]
    assert theirs["body"] == "theirs"

    # Having seen their version, one may replace it.
    seen = await save("both", expected_updated_at=theirs["updated_at"])
    assert seen.status_code == 200, seen.text
    assert seen.json()["body"] == "both"

    # A page opened before this check sends no date: accepted as before.
    assert (await save("old page")).json()["body"] == "old page"


async def test_two_memo_edits_at_once_do_not_both_win(
    db: AsyncSession, seed_concourse_id: int, seed_user_id: int
) -> None:
    """The version is compared under the lock, on the row as it is then."""
    from app.exceptions import ConflictError

    entry = await MemoService.add_entry(
        db,
        parent_type=MemoParentType.concourse,
        parent_id=seed_concourse_id,
        title="Sources",
        user_id=seed_user_id,
    )
    async with async_sessionmaker(db.bind, expire_on_commit=False)() as other:
        # This session has read the row, then the first one changes it.
        assert (await other.get(type(entry), entry.id)) is not None
        seen = entry.updated_at
        await MemoService.update_entry(
            db,
            entry_id=entry.id,
            user_id=seed_user_id,
            body="first",
            expected_updated_at=seen,
        )
        with pytest.raises(ConflictError):
            await MemoService.update_entry(
                other,
                entry_id=entry.id,
                user_id=seed_user_id,
                body="second",
                expected_updated_at=seen,
            )
