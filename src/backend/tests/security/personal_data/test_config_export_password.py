"""The configuration export is open to viewers: it must not carry the password hash."""

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from ..conftest import TenancyFixtures


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["owner", "viewer"])
async def test_config_export_never_holds_the_password(
    tenancy: TenancyFixtures, client: AsyncClient, db: AsyncSession, role: str
) -> None:
    study = tenancy.study_in_a
    study.access_password = "$2b$12$a-hash"
    db.add(study)
    await db.commit()

    response = await client.get(
        f"/api/admin/studies/{study.slug}/export/config",
        headers={"Authorization": f"Bearer {getattr(tenancy, f'token_a_{role}')}"},
    )

    assert response.status_code == 200
    assert "a-hash" not in response.text
    exported = response.json()["study"]
    assert "access_password" not in exported
    assert exported["requires_password"] is True
