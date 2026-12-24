import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession


from app.models import Project, ProjectMember, ProjectRole, User


@pytest.mark.asyncio
async def test_list_projects(
    client: AsyncClient,
    test_user,
    auth_token_factory,
    db: AsyncSession,
):
    """Test listing projects for a user."""
    # Create a project manually for this user
    proj = Project(title="Test Proj", slug="test-proj")
    db.add(proj)
    await db.flush()

    member = ProjectMember(
        project_id=proj.id, user_id=test_user.id, role=ProjectRole.owner
    )
    db.add(member)
    await db.commit()

    headers = auth_token_factory(test_user)
    response = await client.get("/api/admin/projects", headers=headers)
    assert response.status_code == 200
    data = response.json()
    assert len(data["items"]) >= 1
    assert any(d["slug"] == "test-proj" for d in data["items"])


@pytest.mark.asyncio
async def test_create_project(
    client: AsyncClient,
    test_user,
    auth_token_factory,
):
    """Test creating a new project."""
    headers = auth_token_factory(test_user)
    payload = {"title": "New Project", "slug": "new-project-123"}
    response = await client.post("/api/admin/projects", headers=headers, json=payload)
    assert response.status_code == 201
    data = response.json()
    assert data["slug"] == "new-project-123"
    assert data["title"] == "New Project"
    assert len(data["members"]) == 1
    assert data["members"][0]["role"] == "owner"


@pytest.mark.asyncio
async def test_inviting_a_member_says_so(
    client: AsyncClient,
    test_user: User,
    test_project: Project,
    user_factory,
    project_member_factory,
    auth_token_factory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent: list[str] = []
    monkeypatch.setattr(
        "app.routers.admin.projects.send_invitation_email",
        lambda *, email_to, **_: sent.append(email_to),
    )
    member = await user_factory(email="here@example.org")
    await user_factory(email="elsewhere@example.org")
    await project_member_factory(test_project, member, ProjectRole.viewer)

    async def invite(email: str):
        return await client.post(
            f"/api/admin/projects/{test_project.slug}/invitations",
            json={"email": email, "role": "member"},
            headers=auth_token_factory(test_user),
        )

    for email in ("here@example.org", "Here@Example.org"):
        r = await invite(email)
        assert r.status_code == 409, r.text
        assert r.json()["message"] == "already_member"
    assert sent == []

    # An account that is not in this project can still be invited.
    assert (await invite("elsewhere@example.org")).status_code == 200
    assert sent == ["elsewhere@example.org"]


@pytest.mark.asyncio
async def test_taken_project_slug(
    client: AsyncClient,
    test_user: User,
    test_project: Project,
    project_factory,
    auth_token_factory,
) -> None:
    other = await project_factory(owner=test_user)
    r = await client.patch(
        f"/api/admin/projects/{test_project.slug}",
        json={"slug": other.slug},
        headers=auth_token_factory(test_user),
    )
    assert r.status_code == 400, r.text
    assert r.json()["message"] == "Project with this slug already exists"
