"""Consolidated integration tests for data exports (CSV, JSON)."""

import csv
import io
import json
import zipfile

import pytest
import pytest_asyncio
from httpx import AsyncClient

from datetime import datetime, timezone
import uuid

from app.exceptions import NotFoundError
from app.models import (
    AudioRecording,
    Participant,
    ParticipantStatus,
    QSortEntry,
    Statement,
    Study,
    User,
)
from app.routers.admin import exports
from app.services.study_data_service import StudyDataService


@pytest.mark.asyncio
class TestExports:
    """Tests for study data exports."""

    async def test_export_json_dump_success(
        self,
        client: AsyncClient,
        test_user: User,
        seed_study: Study,
        auth_token_factory,
    ):
        headers = auth_token_factory(test_user)
        # Note: endpoint is /dump for the JSON full data
        response = await client.get(
            f"/api/admin/studies/{seed_study.slug}/dump", headers=headers
        )
        assert response.status_code == 200
        assert response.headers["content-type"] == "application/json"
        data = response.json()
        assert "study" in data
        assert "participants" in data

    async def test_export_csv_success(
        self,
        client: AsyncClient,
        test_user: User,
        seed_study: Study,
        auth_token_factory,
    ):
        headers = auth_token_factory(test_user)
        response = await client.get(
            f"/api/admin/studies/{seed_study.slug}/export/csv", headers=headers
        )
        assert response.status_code == 200
        assert "text/csv" in response.headers["content-type"]
        assert len(response.text) > 0

    async def test_export_csv_content_verification(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        """Test that CSV export contains actual participant data."""
        # 1. Setup Study with specific config
        ws = await project_factory(owner=test_user)
        study = await study_factory(project=ws, owner=test_user)

        # Update presort_config to ensure columns clearly exist
        study.presort_config = {
            "enabled": True,
            "fields": {
                "age": {"type": "number", "label": {"en": "Age"}, "required": True},
                "gender": {"type": "select", "options": [], "label": {"en": "Gender"}},
            },
        }
        study.postsort_config = {
            "questions": {"comment": {"type": "text", "label": {"en": "Comment"}}}
        }
        db.add(study)
        await db.commit()
        await db.refresh(study)

        headers = auth_token_factory(test_user)

        # 2. Add statements (factory doesn't add them)
        from app.models import Statement, StatementTranslation

        s1 = Statement(study_id=study.id, code="S1")
        db.add(s1)
        await db.flush()
        db.add(
            StatementTranslation(
                statement_id=s1.id, language_code="en", text="Statement 1"
            )
        )
        await db.commit()

        # 3. Add a completed participant
        test_token = uuid.uuid4()
        p = Participant(
            study_id=study.id,
            session_token=test_token,
            status=ParticipantStatus.completed,
            language_used="en",
            presort_answers={"age": 30, "gender": "Non-binary"},
            postsort_answers={"questions_answers": {"comment": "Great study"}},
            consented_at=datetime.now(timezone.utc),
            submitted_at=datetime.now(timezone.utc),
        )
        db.add(p)
        await db.flush()

        # Add Q-Sort Entry
        entry = QSortEntry(
            participant_id=p.id,
            statement_id=s1.id,
            grid_score=1,
            card_comment="I agree",
        )
        db.add(entry)
        await db.commit()

        study_slug = study.slug
        # Force session refresh so the endpoint sees the new statements and config
        db.expire_all()

        # 3. Export CSV
        response = await client.get(
            f"/api/admin/studies/{study_slug}/export/csv", headers=headers
        )
        assert response.status_code == 200
        content = response.text

        # 4. Verify Content
        # Check specific values
        assert str(test_token) in content
        assert "Non-binary" in content
        assert "Great study" in content

        # Check Header for Statement Code
        assert "S1" in content

        # Check Score (Score for S1 is 1)
        # We might want a more specific check, but ensures data is there
        assert ",1," in content or ",1\r\n" in content or ",1\n" in content

        # Verify Headers exist (simplified check)
        assert "Participant_UID" in content
        assert f"statement_{s1.code}" in content or f"{s1.code}" in content

    async def test_export_participant_csv_success(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        """Test that single participant CSV export works and contains correct data with labels."""
        # 1. Setup Study with options
        ws = await project_factory(owner=test_user)
        study = await study_factory(project=ws, owner=test_user)
        study.presort_config = {
            "enabled": True,
            "fields": {
                "gender": {
                    "type": "select",
                    "label": "Gender",
                    "options": [
                        {"id": "m", "label": "Male"},
                        {"id": "f", "label": "Female"},
                    ],
                }
            },
        }
        db.add(study)
        await db.commit()
        await db.refresh(study)

        # 2. Add a participant with "m"
        test_token = uuid.uuid4()
        p = Participant(
            study_id=study.id,
            session_token=test_token,
            status=ParticipantStatus.completed,
            language_used="en",
            presort_answers={"gender": "m"},
            consented_at=datetime.now(timezone.utc),
            submitted_at=datetime.now(timezone.utc),
            ip_address="127.0.0.1",
        )
        db.add(p)
        await db.commit()
        await db.refresh(p)

        headers = auth_token_factory(test_user)

        # 3. Export Participant CSV
        response = await client.get(
            f"/api/admin/studies/{study.slug}/participants/{p.id}/export/csv",
            headers=headers,
        )
        assert response.status_code == 200
        assert "text/csv" in response.headers["content-type"]
        content = response.text

        # 4. Verify Content
        assert str(test_token) in content
        # Check Label resolution
        assert "Male" in content
        # We don't check for "m" absence globally because it's in headers like "Confirmation_Code"

        # Check metadata
        assert "127.0.0.1" in content
        assert "Duration_Seconds" in content

    async def test_export_participant_json_success(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        """Test that single participant JSON export works."""
        # 1. Setup Study
        ws = await project_factory(owner=test_user)
        study = await study_factory(project=ws, owner=test_user)
        db.add(study)
        await db.commit()
        await db.refresh(study)

        # 2. Add a participant
        test_token = uuid.uuid4()
        p = Participant(
            study_id=study.id,
            session_token=test_token,
            status=ParticipantStatus.completed,
            language_used="en",
            presort_answers={"age": 25},
            consented_at=datetime.now(timezone.utc),
            submitted_at=datetime.now(timezone.utc),
        )
        db.add(p)
        await db.commit()
        await db.refresh(p)

        headers = auth_token_factory(test_user)

        # 3. Export Participant JSON
        response = await client.get(
            f"/api/admin/studies/{study.slug}/participants/{p.id}/export/json",
            headers=headers,
        )
        assert response.status_code == 200
        data = response.json()

        # 4. Verify Content
        assert data["participant"]["presort"]["age"] == 25
        assert data["study"]["slug"] == study.slug
        assert "statement_id_to_index" in data

    async def test_export_research_package_success(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        """Test that the full research package ZIP is generated correctly."""
        # 1. Setup Study with statements and participants
        ws = await project_factory(owner=test_user)
        study = await study_factory(project=ws, owner=test_user)

        # Add a statement and participant to ensure ZIP has content
        from app.models import Statement, StatementTranslation

        stmt = Statement(study_id=study.id, code="S1")
        db.add(stmt)
        await db.commit()
        db.add(
            StatementTranslation(
                statement_id=stmt.id, language_code="en", text="Statement 1"
            )
        )

        p = Participant(
            study_id=study.id,
            session_token=uuid.uuid4(),
            status=ParticipantStatus.completed,
            language_used="en",
        )
        db.add(p)
        await db.commit()
        await db.refresh(study)

        headers = auth_token_factory(test_user)

        # 2. Export Research Package
        response = await client.get(
            f"/api/admin/studies/{study.slug}/export/package",
            headers=headers,
        )
        assert response.status_code == 200
        assert "application/zip" in response.headers["content-type"]

        # 3. Verify ZIP Content
        zip_content = io.BytesIO(response.content)
        with zipfile.ZipFile(zip_content, "r") as z:
            filenames = z.namelist()
            assert "data_all.csv" in filenames
            assert "data_all.json" in filenames
            assert "codebook.txt" in filenames
            assert "statements.csv" in filenames
            assert f"pqmethod/{study.slug}.sta" in filenames
            assert "r_kit/analysis.R" in filenames

    async def test_research_package_analysis_files_exclude_discarded_participants(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        """Research package analysis files must match CSV/R-Kit/PQMethod filtering."""
        ws = await project_factory(owner=test_user)
        study = await study_factory(project=ws, owner=test_user)

        from app.models import Statement, StatementTranslation

        stmt = Statement(study_id=study.id, code="S1", display_order=0)
        db.add(stmt)
        await db.flush()
        db.add(
            StatementTranslation(
                statement_id=stmt.id, language_code="en", text="Statement 1"
            )
        )

        keep_token = uuid.uuid4()
        drop_token = uuid.uuid4()
        kept = Participant(
            study_id=study.id,
            session_token=keep_token,
            status=ParticipantStatus.completed,
            language_used="en",
            is_discarded=False,
        )
        discarded = Participant(
            study_id=study.id,
            session_token=drop_token,
            status=ParticipantStatus.completed,
            language_used="en",
            is_discarded=True,
            discard_reason="quality",
        )
        db.add_all([kept, discarded])
        await db.flush()
        db.add_all(
            [
                QSortEntry(participant_id=kept.id, statement_id=stmt.id, grid_score=1),
                QSortEntry(
                    participant_id=discarded.id,
                    statement_id=stmt.id,
                    grid_score=-1,
                    card_comment="discarded-only-comment",
                ),
            ]
        )
        await db.commit()

        response = await client.get(
            f"/api/admin/studies/{study.slug}/export/package",
            headers=auth_token_factory(test_user),
        )

        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content), "r") as z:
            data_csv = z.read("data_all.csv").decode("utf-8")
            r_data_csv = z.read("r_kit/q_data.csv").decode("utf-8")
            pqmethod_dat = z.read(f"pqmethod/{study.slug}.dat").decode("utf-8")

        assert str(keep_token) in data_csv
        assert str(drop_token) not in data_csv
        assert "discarded-only-comment" not in data_csv
        assert str(drop_token) not in r_data_csv
        assert "discarded-only-comment" not in r_data_csv
        # Two header lines + one kept participant line only.
        assert len(pqmethod_dat.splitlines()) == 3

    async def test_export_participant_csv_not_found(
        self,
        client: AsyncClient,
        test_user: User,
        seed_study: Study,
        auth_token_factory,
    ):
        """Test that exporting a non-existent participant returns 404."""
        headers = auth_token_factory(test_user)
        response = await client.get(
            f"/api/admin/studies/{seed_study.slug}/participants/99999/export/csv",
            headers=headers,
        )
        assert response.status_code == 404

    async def test_export_cross_project_forbidden(
        self,
        client: AsyncClient,
        user_factory,
        project_factory,
        study_factory,
        auth_token_factory,
    ):
        """Ensure admin of Project B cannot export Study from Project A."""
        # Project A & Study A
        user_a = await user_factory()
        ws_a = await project_factory(owner=user_a)
        study_a = await study_factory(project=ws_a, owner=user_a)

        # Project B & User B (Admin of B, unrelated to A)
        user_b = await user_factory()
        await project_factory(owner=user_b)

        headers_b = auth_token_factory(user_b)

        # Attempt to export Study A
        response = await client.get(
            f"/api/admin/studies/{study_a.slug}/export/csv", headers=headers_b
        )

        # Should be 404 (Not Found / Access Denied) or 403
        assert response.status_code in [403, 404]

    async def test_export_zip_success(
        self,
        client: AsyncClient,
        test_user: User,
        seed_study: Study,
        auth_token_factory,
    ):
        headers = auth_token_factory(test_user)
        response = await client.get(
            f"/api/admin/studies/{seed_study.slug}/export/pqmethod", headers=headers
        )
        assert response.status_code == 200
        assert "application/zip" in response.headers["content-type"]

    async def test_rkit_export_column_offset(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        """Test that R-Kit export generates correct column offset in R script."""
        # 1. Setup Study with multiple presort questions
        ws = await project_factory(owner=test_user)
        study = await study_factory(project=ws, owner=test_user)

        # Add presort config with 3 questions
        study.presort_config = {
            "enabled": True,
            "fields": {
                "age": {"type": "number", "label": {"en": "Age"}, "required": True},
                "gender": {"type": "select", "options": [], "label": {"en": "Gender"}},
                "education": {
                    "type": "select",
                    "options": [],
                    "label": {"en": "Education"},
                },
            },
        }
        db.add(study)
        await db.commit()
        await db.refresh(study)

        # Add statements
        from app.models import Statement, StatementTranslation

        s1 = Statement(study_id=study.id, code="S1")
        s2 = Statement(study_id=study.id, code="S2")
        db.add_all([s1, s2])
        await db.flush()

        db.add_all(
            [
                StatementTranslation(
                    statement_id=s1.id, language_code="en", text="Statement 1"
                ),
                StatementTranslation(
                    statement_id=s2.id, language_code="en", text="Statement 2"
                ),
            ]
        )
        await db.commit()

        headers = auth_token_factory(test_user)

        # 2. Export R-Kit
        response = await client.get(
            f"/api/admin/studies/{study.slug}/export/r-kit", headers=headers
        )
        assert response.status_code == 200
        assert "application/zip" in response.headers["content-type"]

        # 3. Extract and verify R script
        import zipfile
        from io import BytesIO

        zip_content = BytesIO(response.content)
        with zipfile.ZipFile(zip_content, "r") as z:
            r_script = z.read("analysis.R").decode("utf-8")

            # Verify dynamic column offset calculation
            # Should be: 10 fixed metadata + 3 presort = 13
            assert "n_meta <- 13" in r_script, (
                "Column offset should be 13 (10 fixed + 3 presort)"
            )

            # Verify it extracts only score columns (every 5th)
            assert "seq(n_meta + 1, n_meta + (n_items * 5), by = 5)" in r_script

            # Verify n_items is set (value depends on session visibility)
            assert "n_items <-" in r_script

            # Verify it includes helpful comments
            assert "CSV Structure" in r_script
            assert "score columns" in r_script

    async def test_exports_keep_participant_order(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        """Discarding and restoring someone moves their row in PostgreSQL, not here."""
        study = await study_factory(
            project=await project_factory(owner=test_user), owner=test_user
        )
        stmt = Statement(study_id=study.id, code="S1", display_order=0)
        people = [
            Participant(
                study_id=study.id,
                session_token=uuid.uuid4(),
                status=ParticipantStatus.completed,
                language_used="en",
            )
            for _ in range(3)
        ]
        db.add(stmt)
        for person in people:
            db.add(person)
            await db.flush()
            db.add(
                QSortEntry(participant_id=person.id, statement_id=stmt.id, grid_score=0)
            )
        await db.commit()
        for discarded in (True, False):
            people[0].is_discarded = discarded
            await db.commit()

        slug, study_id = study.slug, study.id
        tokens = [str(person.session_token) for person in people]
        codes = [token[:8].upper() for token in tokens]
        headers = auth_token_factory(test_user)
        db.expire_all()

        async def export(path: str) -> bytes:
            response = await client.get(
                f"/api/admin/studies/{slug}/{path}", headers=headers
            )
            assert response.status_code == 200
            return response.content

        def csv_tokens(content: bytes) -> list[str]:
            return [
                row["Participant_UID"]
                for row in csv.DictReader(io.StringIO(content.decode("utf-8-sig")))
            ]

        def dat_codes(content: bytes) -> list[str]:
            return [line[:8] for line in content.decode().splitlines()][-3:]

        dump = json.loads(await export("dump"))
        with (
            zipfile.ZipFile(io.BytesIO(await export("export/pqmethod"))) as pqmethod,
            zipfile.ZipFile(io.BytesIO(await export("export/r-kit"))) as r_kit,
            zipfile.ZipFile(io.BytesIO(await export("export/package"))) as package,
        ):
            assert csv_tokens(await export("export/csv")) == tokens
            assert csv_tokens(r_kit.read("q_data.csv")) == tokens
            assert csv_tokens(package.read("data_all.csv")) == tokens
            # The code shown in the interface, so a line leads back to a person.
            assert dat_codes(pqmethod.read(f"{slug}.dat")) == codes
            assert dat_codes(package.read(f"pqmethod/{slug}.dat")) == codes
        assert [p["id"] for p in dump["participants"]] == codes
        sorts = await StudyDataService.get_study_sort_data(db, study_id)
        assert [p["id"] for p in sorts["participants"]] == codes

    async def test_pqmethod_export_says_when_the_grid_does_not_fit(
        self,
        client: AsyncClient,
        test_user: User,
        project_factory,
        study_factory,
        auth_token_factory,
        db,
    ):
        study = await study_factory(
            project=await project_factory(owner=test_user), owner=test_user
        )
        study.grid_config = [{"score": v, "capacity": 1} for v in (-7, 7)]
        await db.commit()
        url = f"/api/admin/studies/{study.slug}/export"
        headers = auth_token_factory(test_user)

        refused = await client.get(f"{url}/pqmethod", headers=headers)
        package = await client.get(f"{url}/package", headers=headers)

        assert refused.status_code == 400
        assert "-6 to 13" in refused.text
        assert package.status_code == 200

    async def test_export_unauthorized(
        self, client: AsyncClient, user_factory, seed_study: Study, auth_token_factory
    ):
        # User who is not a collaborator
        other_user = await user_factory(email="hacker@test.com")
        headers = auth_token_factory(other_user)

        response = await client.get(
            f"/api/admin/studies/{seed_study.slug}/dump", headers=headers
        )
        # check_study_permission returns 404 for studies you can't see
        assert response.status_code == 404


class _Storage:
    """An object store that holds only some of the recordings."""

    def __init__(self, held: set[str]):
        self.held = held

    async def download_object(self, s3_key: str) -> bytes:
        if s3_key not in self.held:
            raise NotFoundError("Audio file")
        return b"sound"


@pytest_asyncio.fixture
async def recorded(db, test_user, project_factory, study_factory, auth_token_factory):
    """A study whose only participant left two recordings: its addresses and a login."""
    study = await study_factory(
        project=await project_factory(owner=test_user), owner=test_user
    )
    participant = Participant(
        study_id=study.id, session_token=uuid.uuid4(), language_used="en"
    )
    participant.audio_recordings = [
        AudioRecording(
            question_key=key,
            s3_bucket="b",
            s3_key=key,
            file_size_bytes=5,
            mime_type="audio/webm",
        )
        for key in ("card_1", "card_2")
    ]
    db.add(participant)
    db.add(Statement(study_id=study.id, code="S1", display_order=0))
    await db.commit()
    url = f"/api/admin/studies/{study.slug}"
    found = url, f"{url}/participants/{participant.id}", auth_token_factory(test_user)
    db.expire_all()
    return found


@pytest.mark.asyncio
@pytest.mark.parametrize("held", [{"card_1"}, set()])
async def test_audio_zip_skips_missing_objects(
    client: AsyncClient, recorded, monkeypatch, held
):
    """One lost file used to turn the whole archive into a 404."""
    monkeypatch.setattr(exports, "get_storage_service", lambda: _Storage(held))
    _, participant_url, headers = recorded

    response = await client.get(f"{participant_url}/export/audio", headers=headers)

    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        names = set(archive.namelist())
        assert names == {f"{key}.webm" for key in held} | {
            "metadata.json",
            "missing.txt",
        }
        missing = archive.read("missing.txt").decode()
        described = json.loads(archive.read("metadata.json"))
    assert {k for k in ("card_1", "card_2") if k in missing} == (
        {"card_1", "card_2"} - held
    )
    assert {entry["question_key"] for entry in described} == held


@pytest.mark.asyncio
async def test_spreadsheet_csv_opens_with_accents(client: AsyncClient, recorded):
    """Excel reads a CSV as UTF-8 only behind a byte order mark. R must not see one."""
    study_url, participant_url, headers = recorded

    async def get(url: str) -> bytes:
        response = await client.get(url, headers=headers)
        assert response.status_code == 200
        return response.content

    bom = "\ufeff".encode()
    assert (await get(f"{study_url}/export/csv")).startswith(bom)
    assert (await get(f"{participant_url}/export/csv")).startswith(bom)
    with zipfile.ZipFile(
        io.BytesIO(await get(f"{study_url}/export/package"))
    ) as package:
        assert package.read("data_all.csv").startswith(bom)
        assert package.read("statements.csv").startswith(bom)
        assert not package.read("r_kit/q_data.csv").startswith(bom)
    with zipfile.ZipFile(io.BytesIO(await get(f"{study_url}/export/r-kit"))) as r_kit:
        assert not r_kit.read("q_data.csv").startswith(bom)
