"""Links that died of the hidden 90-day expiry work again after the migration."""

from datetime import datetime, timedelta, timezone

from app.models import RecruitmentLink, RecruitmentLinkType
from tests.integration.test_draft_revision_migration import _alembic


async def test_migration_revives_every_expired_link(client, db, active_study):
    created = datetime.now(timezone.utc) - timedelta(days=100)

    def link(token: str, expires_at: datetime) -> RecruitmentLink:
        return RecruitmentLink(
            study_id=active_study.id,
            type=RecruitmentLinkType.public,
            token=token,
            created_at=created,
            expires_at=expires_at,
        )

    hidden = link("hidden-90", created + timedelta(days=90))
    # Pushed forward once in the database: no screen shows that date either.
    pushed = link("pushed-back", created + timedelta(days=99))
    db.add_all([hidden, pushed])
    await db.commit()
    url = f"/api/study/{active_study.slug}?link_token="
    assert (await client.get(url + "hidden-90")).status_code == 403

    _alembic("stamp", "b839ce2f641a")
    _alembic("upgrade", "a7c3e91d5f20")

    await db.refresh(hidden)
    await db.refresh(pushed)
    assert hidden.expires_at is None
    assert pushed.expires_at is None
    assert (await client.get(url + "hidden-90")).status_code == 200
