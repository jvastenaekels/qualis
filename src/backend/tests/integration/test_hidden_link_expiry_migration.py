"""Links that died of the hidden 90-day expiry work again after the migration."""

from datetime import datetime, timedelta, timezone

from app.models import RecruitmentLink, RecruitmentLinkType
from tests.integration.test_draft_revision_migration import _alembic


async def test_migration_revives_links_and_keeps_a_date_set_by_hand(
    client, db, active_study
):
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
    by_hand = link("by-hand", created + timedelta(days=30))
    db.add_all([hidden, by_hand])
    await db.commit()
    url = f"/api/study/{active_study.slug}?link_token="
    assert (await client.get(url + "hidden-90")).status_code == 403

    _alembic("stamp", "b839ce2f641a")
    _alembic("upgrade", "a7c3e91d5f20")

    await db.refresh(hidden)
    await db.refresh(by_hand)
    assert hidden.expires_at is None
    assert by_hand.expires_at == created + timedelta(days=30)
    assert (await client.get(url + "hidden-90")).status_code == 200
