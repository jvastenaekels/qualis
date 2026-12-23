import pytest
from httpx import AsyncClient
from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession
from app.models import ConcourseItem, ConcourseItemTranslation, Study


@pytest.mark.asyncio
async def test_update_study_optimistic_locking(
    client: AsyncClient,
    db: AsyncSession,
    seed_study: Study,
    test_user,
    auth_token_factory,
):
    """Test that concurrent updates are prevented by optimistic locking."""
    auth_headers = auth_token_factory(test_user)

    # 1. Get initial state
    response = await client.get(
        f"/api/admin/studies/{seed_study.slug}", headers=auth_headers
    )
    assert response.status_code == status.HTTP_200_OK
    study_data = response.json()
    last_updated_at = study_data["updated_at"]

    # 2. Simulate User A updating the study
    import asyncio

    await asyncio.sleep(1.1)
    update_response = await client.patch(
        f"/api/admin/studies/{seed_study.slug}",
        headers=auth_headers,
        json={"show_statement_codes": True, "last_updated_at": last_updated_at},
    )
    assert update_response.status_code == status.HTTP_200_OK
    updated_study = update_response.json()
    new_updated_at = updated_study["updated_at"]
    assert new_updated_at != last_updated_at

    # 3. User B saves with the timestamp from before A's write. The study is
    #    a draft — the state in which two researchers actually edit the same
    #    configuration — and the lock applies there too. The 409 carries the
    #    server's current study so the designer can run its three-way merge
    #    (useStudyPersistence.applyConflict) instead of overwriting A.
    conflict_response = await client.patch(
        f"/api/admin/studies/{seed_study.slug}",
        headers=auth_headers,
        json={"show_statement_codes": False, "last_updated_at": last_updated_at},
    )

    assert conflict_response.status_code == status.HTTP_409_CONFLICT
    body = conflict_response.json()
    assert body["code"] == "conflict"
    server_state = body["details"]["server_state"]
    assert server_state["slug"] == seed_study.slug
    assert server_state["show_statement_codes"] is True  # A's write, untouched
    assert server_state["updated_at"] == new_updated_at

    # 4. B retries with the server's timestamp (what the merge hands back).
    retry = await client.patch(
        f"/api/admin/studies/{seed_study.slug}",
        headers=auth_headers,
        json={"show_statement_codes": False, "last_updated_at": new_updated_at},
    )
    assert retry.status_code == status.HTTP_200_OK
    assert retry.json()["show_statement_codes"] is False


@pytest.mark.asyncio
async def test_update_study_no_locking_if_timestamp_missing(
    client: AsyncClient,
    db: AsyncSession,
    seed_study: Study,
    test_user,
    auth_token_factory,
):
    """Verify that updates still work without last_updated_at (LWW fallback or legacy)."""
    auth_headers = auth_token_factory(test_user)
    # This ensures we don't break existing scripts/clients that don't use the feature yet.
    response = await client.patch(
        f"/api/admin/studies/{seed_study.slug}",
        headers=auth_headers,
        json={"show_statement_codes": True},
    )
    assert response.status_code == status.HTTP_200_OK


@pytest.mark.asyncio
async def test_update_study_same_timestamp_works(
    client: AsyncClient,
    db: AsyncSession,
    seed_study: Study,
    test_user,
    auth_token_factory,
):
    """Verify that update works if timestamps match exactly."""
    auth_headers = auth_token_factory(test_user)
    response = await client.get(
        f"/api/admin/studies/{seed_study.slug}", headers=auth_headers
    )
    last_updated_at = response.json()["updated_at"]

    update_response = await client.patch(
        f"/api/admin/studies/{seed_study.slug}",
        headers=auth_headers,
        json={
            "show_statement_codes": not seed_study.show_statement_codes,
            "last_updated_at": last_updated_at,
        },
    )
    assert update_response.status_code == status.HTTP_200_OK


def _statements(study: dict, **texts: str) -> list[dict]:
    """The statements as the designer sends them back, some with another text."""
    return [
        {
            "code": s["code"],
            "translations": [
                {"language_code": "en", "text": texts.get(s["code"], t["text"])}
                for t in s["translations"]
            ],
        }
        for s in study["statements"]
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change", ["title", "statement text", "statement order", "import", "sync"]
)
async def test_every_content_change_reaches_the_edit_lock(
    change, client, db, seed_study, seed_concourse_id, test_user, auth_token_factory
):
    """Whoever loaded the study before the change is told, whatever changed."""
    headers = auth_token_factory(test_user)
    url = f"/api/admin/studies/{seed_study.slug}"
    item = ConcourseItem(
        concourse_id=seed_concourse_id,
        code="C1",
        translations=[ConcourseItemTranslation(language_code="en", text="From C1")],
    )
    db.add(item)
    await db.commit()
    imported = {"concourse_id": seed_concourse_id, "item_ids": [item.id]}
    if change == "sync":
        await client.post(f"{url}/import-concourse", headers=headers, json=imported)
        db.expire_all()  # The requests share this session: make them read the rows.

    before = (await client.get(url, headers=headers)).json()
    if change == "import":
        response = await client.post(
            f"{url}/import-concourse", headers=headers, json=imported
        )
    elif change == "sync":
        linked = next(s for s in before["statements"] if s["code"] == "C1")
        response = await client.post(
            f"{url}/sync-statement/{linked['id']}", headers=headers
        )
    else:
        texts = {"S1": "Reworded"} if change == "statement text" else {}
        statements = _statements(before, **texts)
        if change == "statement order":
            statements.reverse()
        title = {**before["translations"][0], "title": "Another title"}
        response = await client.patch(
            url,
            headers=headers,
            json={"translations": [title]}
            if change == "title"
            else {"statements": statements},
        )
    assert response.status_code == 200, response.text
    assert response.json()["updated_at"] > before["updated_at"]

    late = await client.patch(
        url,
        headers=headers,
        json={"show_statement_codes": True, "last_updated_at": before["updated_at"]},
    )
    assert late.status_code == 409
    state = late.json()["details"]["server_state"]
    assert state["updated_at"] == response.json()["updated_at"]


@pytest.mark.asyncio
@pytest.mark.parametrize("code", ["S1", "NEW"])
async def test_a_statement_code_used_twice_is_refused(
    code, client, seed_study, test_user, auth_token_factory
):
    headers = auth_token_factory(test_user)
    url = f"/api/admin/studies/{seed_study.slug}"
    before = (await client.get(url, headers=headers)).json()
    twice = {"code": code, "translations": [{"language_code": "en", "text": "x"}]}

    response = await client.patch(
        url,
        headers=headers,
        json={
            "show_statement_codes": True,
            "statements": [*_statements(before)[1:], twice, twice],
        },
    )
    assert response.status_code == 400
    assert code in response.json()["message"]
    assert (await client.get(url, headers=headers)).json() == before


@pytest.mark.asyncio
@pytest.mark.parametrize("where", ["statements", "translations"])
async def test_a_language_given_twice_is_refused(
    where, client, seed_study, test_user, auth_token_factory
):
    headers = auth_token_factory(test_user)
    url = f"/api/admin/studies/{seed_study.slug}"
    before = (await client.get(url, headers=headers)).json()
    if where == "statements":
        content = _statements(before)
        content[1]["translations"] += [{"language_code": "fr", "text": "x"}] * 2
    else:
        french = {**before["translations"][0], "language_code": "fr"}
        content = [*before["translations"], french, french]

    response = await client.patch(url, headers=headers, json={where: content})
    assert response.status_code == 400
    assert "fr" in response.json()["message"]
    assert where == "translations" or "S2" in response.json()["message"]
    assert (await client.get(url, headers=headers)).json() == before


@pytest.mark.asyncio
async def test_an_address_already_taken_is_refused(
    client, db, seed_study, test_user, auth_token_factory
):
    headers = auth_token_factory(test_user)
    db.add(
        Study(
            slug="taken-address",
            project_id=seed_study.project_id,
            grid_config=[],
            presort_config={},
            postsort_config={},
        )
    )
    await db.commit()
    url = f"/api/admin/studies/{seed_study.slug}"

    response = await client.patch(url, headers=headers, json={"slug": "taken-address"})
    assert response.status_code == 400
    assert response.json()["message"] == "A study with this address already exists."
    same = await client.patch(url, headers=headers, json={"slug": seed_study.slug})
    assert same.status_code == 200
