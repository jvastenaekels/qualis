# Qualis - Open-source platform for conducting Q-methodology research
# Copyright (C) 2025 Julien Vastenekels
# Licensed under the GNU Affero General Public License v3.0 or later.

"""Integration tests for submission_service.py race-condition branches.

Audit finding: F-04-001 — submission_service.py race conditions (major, prod)

Strategy:
- IntegrityError path: inject a participant directly into the DB BEFORE calling
  process_submission with the same session_token, forcing the INSERT to collide
  and the except-IntegrityError branch to kick in.
- ConcurrencyError (resume code): the record_consent path has a savepoint-retry
  loop for resume-code collisions. We simulate exhaustion by pre-filling every
  possible resume code (or by monkeypatching). See individual test docstrings.
- already_submitted fast-path: calling process_submission for a completed
  participant must return idempotent data, not duplicate rows.
"""

import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import selectinload

from app.exceptions import ConcurrencyError, ValidationError
from app.models import (
    Participant,
    ParticipantStatus,
    QSortEntry,
    RecruitmentLink,
    RecruitmentLinkType,
    Study,
)
from app.schemas import QSortEntryInput, SubmissionInput
from app.services.recruitment_service import RecruitmentService
from app.services.submission_service import SubmissionService


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _make_valid_qsort(study: Study) -> list[QSortEntryInput]:
    """Build a valid full Q-sort distribution for seed_study's grid_config.

    seed_study grid_config: [{score:-1, capacity:1}, {score:0, capacity:2}, {score:1, capacity:1}]
    → 4 cards total, matching the 4 statements.
    """
    stmts = study.statements
    return [
        QSortEntryInput(statement_id=stmts[0].id, grid_score=-1),
        QSortEntryInput(statement_id=stmts[1].id, grid_score=0),
        QSortEntryInput(statement_id=stmts[2].id, grid_score=0),
        QSortEntryInput(statement_id=stmts[3].id, grid_score=1),
    ]


# ---------------------------------------------------------------------------
# F-04-001 tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_process_submission_integrity_error_returns_existing(
    db: AsyncSession, active_study: Study
):
    """IntegrityError branch: when a participant with the same session_token
    already exists in the DB, process_submission must resolve it gracefully
    and return the existing participant's data rather than crash.

    We simulate the race condition by pre-inserting the participant record
    before calling process_submission.  The service's INSERT will fail with
    an IntegrityError (unique constraint on session_token), the except-branch
    rolls back, re-fetches the row, and continues.
    """
    session_token = uuid.uuid4()

    # Pre-insert participant (simulates the "other request that won the race")
    pre_existing = Participant(
        study_id=active_study.id,
        session_token=session_token,
        language_used="en",
        status=ParticipantStatus.started,
        confirmation_code=str(session_token)[:8].upper(),
        last_step_reached=1,
        last_step_reached_at=datetime.now(timezone.utc),
    )
    db.add(pre_existing)
    await db.commit()

    # Now call process_submission with the same token — should not raise
    data = SubmissionInput(
        session_token=session_token,
        study_slug=active_study.slug,
        language_used="en",
        status=ParticipantStatus.started,
        qsort=[QSortEntryInput(statement_id=active_study.statements[0].id, grid_score=0)],
    )

    result = await SubmissionService.process_submission(db, data, "127.0.0.1")

    # The service must have returned data for the existing participant
    assert "id" in result
    assert result["id"] == pre_existing.id

    # Only ONE participant row must exist (no double-insert)
    rows = (
        await db.execute(
            select(Participant).where(Participant.session_token == session_token)
        )
    ).scalars().all()
    assert len(rows) == 1


@pytest.mark.asyncio
async def test_process_submission_already_completed_is_idempotent(
    db: AsyncSession, active_study: Study
):
    """already_submitted path: submitting again for a completed participant must
    return the original confirmation code and set already_submitted=True,
    without creating duplicate Q-sort entries.
    """
    session_token = uuid.uuid4()
    original_code = str(session_token)[:8].upper()

    # Create a completed participant with Q-sort entries.
    # consented_at must be set because consent-check runs before the
    # already_submitted early-return branch in process_submission.
    participant = Participant(
        study_id=active_study.id,
        session_token=session_token,
        language_used="en",
        status=ParticipantStatus.completed,
        confirmation_code=original_code,
        consented_at=datetime.now(timezone.utc),
        submitted_at=datetime.now(timezone.utc),
        last_step_reached=5,
        last_step_reached_at=datetime.now(timezone.utc),
    )
    db.add(participant)
    await db.flush()

    entry = QSortEntry(
        participant_id=participant.id,
        statement_id=active_study.statements[0].id,
        grid_score=0,
    )
    db.add(entry)
    await db.commit()

    # Submit again (race condition: duplicate HTTP request)
    data = SubmissionInput(
        session_token=session_token,
        study_slug=active_study.slug,
        language_used="en",
        status=ParticipantStatus.completed,
        qsort=_make_valid_qsort(active_study),
    )

    result = await SubmissionService.process_submission(db, data, "127.0.0.1")

    assert result["already_submitted"] is True
    assert result["confirmation_code"] == original_code

    # Q-sort entries must NOT have been duplicated
    qsorts = (
        await db.execute(
            select(QSortEntry).where(QSortEntry.participant_id == participant.id)
        )
    ).scalars().all()
    assert len(qsorts) == 1  # still only the original entry


@pytest.mark.asyncio
async def test_process_submission_wrong_study_raises_validation_error(
    db: AsyncSession, active_study: Study, user_factory, project_factory
):
    """Session token that belongs to a different study must raise ValidationError,
    not silently succeed.
    """
    session_token = uuid.uuid4()

    # Create participant attached to active_study
    participant = Participant(
        study_id=active_study.id,
        session_token=session_token,
        language_used="en",
        status=ParticipantStatus.started,
        last_step_reached=1,
        last_step_reached_at=datetime.now(timezone.utc),
    )
    db.add(participant)
    await db.commit()

    # Build a second study so we can submit to it using the first study's token
    from app.models import (
        Study,
        StudyState,
        StudyTranslation,
        Statement,
        StatementTranslation,
        Project,
        ProjectMember,
        ProjectRole,
        User,
    )
    from app.utils.security import get_password_hash

    user2 = User(email="cross@example.com", hashed_password=get_password_hash("pw"))
    db.add(user2)
    await db.flush()

    proj2 = Project(title="P2", slug="p2-slug")
    db.add(proj2)
    await db.flush()

    db.add(ProjectMember(project_id=proj2.id, user_id=user2.id, role=ProjectRole.owner))

    study2 = Study(
        slug="other-study-xid",
        project_id=proj2.id,
        state=StudyState.active,
        grid_config=[{"score": 0, "capacity": 1}],
        presort_config={},
        postsort_config={},
    )
    db.add(study2)
    await db.flush()

    db.add(
        StudyTranslation(
            study_id=study2.id,
            language_code="en",
            title="Other",
            description="",
        )
    )

    s = Statement(study_id=study2.id, code="X1")
    db.add(s)
    await db.flush()
    db.add(StatementTranslation(statement_id=s.id, language_code="en", text="X1"))
    await db.commit()

    data = SubmissionInput(
        session_token=session_token,
        study_slug=study2.slug,  # different study!
        language_used="en",
        status=ParticipantStatus.started,
        qsort=[QSortEntryInput(statement_id=s.id, grid_score=0)],
    )

    with pytest.raises(ValidationError, match="does not belong to this study"):
        await SubmissionService.process_submission(db, data, "127.0.0.1")


@pytest.mark.asyncio
async def test_process_submission_completed_without_consent_raises(
    db: AsyncSession, active_study: Study
):
    """A completed (non-test) submission for a participant with no consent record
    must raise ValidationError, not silently succeed.

    This validates the concurrency guard at line ~368 of submission_service.py.
    """
    session_token = uuid.uuid4()

    # Create a started participant with NO consented_at (consent step was skipped)
    participant = Participant(
        study_id=active_study.id,
        session_token=session_token,
        language_used="en",
        status=ParticipantStatus.started,
        consented_at=None,  # explicit: no consent
        last_step_reached=1,
        last_step_reached_at=datetime.now(timezone.utc),
    )
    db.add(participant)
    await db.commit()

    data = SubmissionInput(
        session_token=session_token,
        study_slug=active_study.slug,
        language_used="en",
        status=ParticipantStatus.completed,
        qsort=_make_valid_qsort(active_study),
    )

    with pytest.raises(ValidationError, match="consent has not been recorded"):
        await SubmissionService.process_submission(db, data, "127.0.0.1")


@pytest.mark.asyncio
async def test_record_consent_idempotent_for_existing_participant(
    db: AsyncSession, active_study: Study
):
    """Calling record_consent twice with the same session_token must update the
    existing participant (not create a second row) — verifying the UPDATE branch
    that runs when the participant already exists.
    """
    session_token = uuid.uuid4()

    # First call: creates the participant
    result1 = await SubmissionService.record_consent(
        db=db,
        study_slug=active_study.slug,
        session_token=session_token,
        language_code="en",
        consent_hash="hash-v1",
        ip_address="1.2.3.4",
    )
    assert result1["status"] == "recorded"

    # Second call: should update, not insert
    result2 = await SubmissionService.record_consent(
        db=db,
        study_slug=active_study.slug,
        session_token=session_token,
        language_code="fr",
        consent_hash="hash-v2",
        ip_address="5.6.7.8",
    )
    assert result2["status"] == "recorded"

    # Exactly one participant row
    rows = (
        await db.execute(
            select(Participant).where(Participant.session_token == session_token)
        )
    ).scalars().all()
    assert len(rows) == 1

    # language_used is still updated on re-consent
    assert rows[0].language_used == "fr"
    # consent_hash is first-consent-wins (gated with consented_at, audit C1):
    # it must NOT change on re-consent so the hash and timestamp can't desync.
    assert rows[0].consent_hash == "hash-v1"


@pytest.mark.asyncio
async def test_record_consent_resume_code_generated(
    db: AsyncSession, active_study: Study
):
    """record_consent must generate a non-null resume code on the happy path."""
    session_token = uuid.uuid4()

    result = await SubmissionService.record_consent(
        db=db,
        study_slug=active_study.slug,
        session_token=session_token,
        language_code="en",
        consent_hash="hash-abc",
    )

    assert result["status"] == "recorded"
    assert result["resume_code"] is not None
    assert len(result["resume_code"]) > 0

    # Also check the DB row
    p = (
        await db.execute(
            select(Participant).where(Participant.session_token == session_token)
        )
    ).scalar_one()
    assert p.resume_code is not None


@pytest.mark.asyncio
async def test_record_consent_cuncurrency_error_raised_when_resume_code_exhausted(
    db: AsyncSession, active_study: Study, monkeypatch
):
    """ConcurrencyError branch: if generate_unique_resume_code always returns
    the same colliding code, after 3 attempts ConcurrencyError must be raised.

    Forces the path by monkeypatching `generate_unique_resume_code` to
    return a fixed code, then pre-inserting a participant carrying that
    code so every attempt by the service hits the unique constraint.

    Regression check for the savepoint-retry bug: the original
    `async with begin_nested()` pattern left the session DEACTIVE after
    the first IntegrityError, raising PendingRollbackError instead of
    allowing the retry.  Service now uses explicit savepoint
    begin/commit/rollback (submission_service.py:91-105) so the outer
    transaction stays alive across all 3 attempts.
    """
    # Pre-insert a participant with the colliding resume code so the
    # unique constraint fires.
    colliding_code = "FIXED-COLLIDE-001"
    db.add(
        Participant(
            study_id=active_study.id,
            session_token=uuid.uuid4(),
            language_used="en",
            resume_code=colliding_code,
        )
    )
    await db.commit()

    # Force the generator to always return the same code so all 3 retries
    # hit the unique constraint.
    async def _always_collide(_db, _lang):
        return colliding_code

    # The service imports `generate_unique_resume_code` lazily inside the
    # function from `app.resume_codes`, so we patch the source module.
    monkeypatch.setattr(
        "app.resume_codes.generate_unique_resume_code",
        _always_collide,
    )

    with pytest.raises(ConcurrencyError):
        await SubmissionService.record_consent(
            db=db,
            study_slug=active_study.slug,
            session_token=uuid.uuid4(),
            language_code="en",
            consent_hash="hash",
            ip_address="127.0.0.1",
        )


# ---------------------------------------------------------------------------
# A row read before the lock must be read again under it
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_late_submit_sees_a_completed_row(db: AsyncSession, active_study: Study):
    """A slow request that saw ``started`` must not write over a row that
    another request completed in the meantime."""
    session_token = uuid.uuid4()
    db.add(
        Participant(
            study_id=active_study.id,
            session_token=session_token,
            language_used="en",
            status=ParticipantStatus.started,
            confirmation_code="CODE0001",
            consented_at=datetime.now(timezone.utc),
        )
    )
    await db.commit()

    async with async_sessionmaker(db.bind, expire_on_commit=False)() as slow:
        by_token = select(Participant).where(Participant.session_token == session_token)
        seen = (await slow.execute(by_token)).scalar_one()
        assert seen.status == ParticipantStatus.started

        await db.execute(
            update(Participant)
            .where(Participant.session_token == session_token)
            .values(
                status=ParticipantStatus.completed, presort_answers={"age": 25}
            )
        )
        await db.commit()

        participant, created = await SubmissionService._find_or_create_participant(
            slow,
            SubmissionInput(
                session_token=session_token,
                study_slug=active_study.slug,
                language_used="en",
                status=ParticipantStatus.started,
                qsort=[],
            ),
            active_study,
            presort_answers={},
            postsort_answers={},
            confirmation_code="CODE0002",
            hashed_ip="",
            user_agent=None,
        )

    assert created is False
    assert participant.status == ParticipantStatus.completed
    assert participant.presort_answers == {"age": 25}


@pytest.mark.asyncio
async def test_two_people_cannot_share_the_last_place_of_a_link(
    db: AsyncSession, active_study: Study
):
    db.add(
        RecruitmentLink(
            study_id=active_study.id,
            type=RecruitmentLinkType.individual,
            token="one-place",
            capacity=1,
        )
    )
    await db.commit()

    async with async_sessionmaker(db.bind, expire_on_commit=False)() as slow:
        seen = await RecruitmentService.validate_link_token(
            slow, active_study.id, "one-place"
        )
        assert seen is not None

        assert await RecruitmentService.increment_usage(db, seen.id) is True
        await db.commit()

        assert await RecruitmentService.increment_usage(slow, seen.id) is False
