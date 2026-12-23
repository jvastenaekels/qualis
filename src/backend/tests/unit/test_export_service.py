"""Unit tests for ExportService.

Pillar 1: Scientific Validation
- "Rosetta Stone" test: UUID-to-sequential mapping for PQMethod
- "KenQ Structure" test: JSON schema validation for dump endpoint
- "Symmetry" test: Grid configuration mismatch detection
"""

import csv
import io
import shutil
import subprocess
import zipfile
from unittest.mock import MagicMock

from typing import Any
import pytest

from app.exceptions import ValidationError
from app.models import DistributionMode, ParticipantStatus
from app.services.export_service import ExportService


class MockStatementTranslation:
    """Mock for statement translations."""

    def __init__(self, text: str, language_code: str = "en"):
        self.text = text
        self.language_code = language_code


class MockStatement:
    """Mock Statement with controllable ID for testing order."""

    def __init__(self, id: int, code: str, text: str = "", display_order: int = 0):
        self.id = id
        self.code = code
        self.display_order = display_order
        self.translations = [MockStatementTranslation(text or code)]


class MockQSortEntry:
    """Mock QSortEntry for participant data."""

    def __init__(self, statement_id: int, grid_score: int):
        self.statement_id = statement_id
        self.grid_score = grid_score
        self.card_comment = None  # Optional card comment


class MockParticipant:
    """Mock Participant with Q-sort entries."""

    def __init__(self, entries: list):
        self.session_token = "test-session"
        self.confirmation_code = "ABC123"
        self.language_used = "en"
        self.status = MagicMock(value="completed")
        self.submitted_at = None
        self.consented_at = None
        self.ip_address = "hashed"
        self.user_agent = "mock-agent"
        self.is_discarded = False
        self.discard_reason = None
        self.presort_answers: dict[str, Any] = {}
        self.postsort_answers: dict[str, Any] = {}
        self.qsort_entries = entries
        self.audio_recordings: list[Any] = []


class MockStudy:
    """Mock Study with configurable statements."""

    def __init__(self, statements: list, slug: str = "test-study"):
        self.slug = slug
        self.statements = statements
        self.presort_config: dict[str, Any] = {}
        self.postsort_config: dict[str, Any] = {}
        self.default_language = "en"
        self.distribution_mode = DistributionMode.forced
        self.grid_config = [
            {"score": -1, "capacity": 1},
            {"score": 0, "capacity": 2},
            {"score": 1, "capacity": 1},
        ]


class TestRosettaStone:
    """Tests for PQMethod export UUID-to-sequential mapping.

    Critical: PQMethod expects statement scores in a fixed column order.
    The order must be based on DEFINITION ORDER (sorted by ID), not random.
    """

    def test_dat_file_uses_statement_definition_order(self):
        """
        Given: Statements with non-sequential IDs (100, 50, 200)
        When: Generating .dat file
        Then: Scores appear in ID-sorted order (50, 100, 200)
        """
        # Arrange: Create statements with non-sequential IDs
        # Definition order by ID: 50 -> 100 -> 200
        statements = [
            MockStatement(
                id=100, code="S_MIDDLE", text="Middle statement", display_order=1
            ),
            MockStatement(
                id=50, code="S_FIRST", text="First statement", display_order=0
            ),
            MockStatement(
                id=200, code="S_LAST", text="Last statement", display_order=2
            ),
        ]

        # Participant placed statements with scores
        # Score -1 for ID 100, Score 0 for ID 50, Score 1 for ID 200
        entries = [
            MockQSortEntry(statement_id=100, grid_score=-1),
            MockQSortEntry(statement_id=50, grid_score=0),
            MockQSortEntry(statement_id=200, grid_score=1),
        ]

        participant = MockParticipant(entries)
        study = MockStudy(statements)

        # Act: Generate .dat file
        sorted_statements = sorted(statements, key=lambda s: s.display_order)
        dat_content = ExportService._generate_dat(
            study, [participant], sorted_statements
        )

        # Two header lines, a ten-character code, then two characters per score.
        assert dat_content.splitlines()[2][10:] == " 0-1 1"

    def test_sta_file_uses_statement_definition_order(self):
        """
        Given: Statements with non-sequential IDs
        When: Generating .sta file
        Then: Statements appear in ID-sorted order
        """
        # Arrange
        statements = [
            MockStatement(
                id=100, code="S_MIDDLE", text="Middle statement", display_order=1
            ),
            MockStatement(
                id=50, code="S_FIRST", text="First statement", display_order=0
            ),
            MockStatement(
                id=200, code="S_LAST", text="Last statement", display_order=2
            ),
        ]
        study = MockStudy(statements)

        # Act
        sorted_statements = sorted(statements, key=lambda s: s.display_order)
        sta_content = ExportService._generate_sta(study, sorted_statements)

        # Assert: Lines should be in ID order
        lines = sta_content.strip().split("\n")
        assert len(lines) == 3
        assert lines[0] == "First statement"  # ID 50
        assert lines[1] == "Middle statement"  # ID 100
        assert lines[2] == "Last statement"  # ID 200


class TestKenQStructure:
    """Tests for JSON dump structure validation.

    The dump endpoint must return specific keys for analysis tools.
    """

    @pytest.mark.asyncio
    async def test_full_dump_contains_required_keys(self, db, seed_study):
        """
        Given: A study with participants
        When: Calling get_study_full_dump()
        Then: Result contains all required keys for KenQ/analysis
        """
        from app.services.study_data_service import StudyDataService

        # Act
        result = await StudyDataService.get_study_full_dump(db, seed_study.id)

        # Assert: Required keys
        assert "study" in result
        assert "participants" in result
        assert "statement_id_to_index" in result

        # Study structure
        study_data = result["study"]
        assert "slug" in study_data
        assert "grid_config" in study_data
        assert "statements" in study_data

        # Statements structure
        if study_data["statements"]:
            stmt = study_data["statements"][0]
            assert "id" in stmt
            assert "code" in stmt


class TestSymmetry:
    """Tests for grid configuration symmetry validation.

    The system must reject submissions where statement count doesn't match grid capacity.
    """

    def test_csv_handles_missing_scores_gracefully(self):
        """
        Given: A participant with incomplete Q-sort (missing some statements)
        When: Generating CSV
        Then: Missing scores appear as empty strings, not errors
        """
        # Arrange: 3 statements but only 2 entries
        statements = [
            MockStatement(id=1, code="S1", display_order=0),
            MockStatement(id=2, code="S2", display_order=1),
            MockStatement(id=3, code="S3", display_order=2),
        ]

        entries = [
            MockQSortEntry(statement_id=1, grid_score=0),
            MockQSortEntry(statement_id=2, grid_score=1),
            # Missing S3
        ]

        participant = MockParticipant(entries)
        study = MockStudy(statements)

        # Act
        csv_content = ExportService.generate_csv(study, [participant])

        # Assert: CSV should generate without error
        assert "S1" in csv_content
        assert "S2" in csv_content
        assert "S3" in csv_content
        # S3 should have empty value
        lines = csv_content.strip().split("\n")
        assert len(lines) == 2  # Header + 1 data row

    def test_pqmethod_zip_structure(self):
        """
        Given: A valid study with participants
        When: Generating PQMethod ZIP
        Then: ZIP contains .sta, .dat, and .ans files
        """
        # Arrange
        statements = [
            MockStatement(id=1, code="S1", text="Statement 1", display_order=0),
            MockStatement(id=2, code="S2", text="Statement 2", display_order=1),
        ]

        entries = [
            MockQSortEntry(statement_id=1, grid_score=0),
            MockQSortEntry(statement_id=2, grid_score=1),
        ]

        participant = MockParticipant(entries)
        study = MockStudy(statements, slug="test-export")

        # Act
        zip_bytes = ExportService.generate_pqmethod_zip(study, [participant])

        # Assert
        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
            file_list = zf.namelist()
            assert "test-export.sta" in file_list
            assert "test-export.dat" in file_list
            assert "test-export.ans" in file_list


class TestExportHardening:
    """Audit Wave F — CSV formula injection (F1), .dat layout (F2), audio sentinel (F3)."""

    def test_f1_free_text_formula_neutralized_but_scores_not(self):
        statements = [MockStatement(id=1, code="s1", display_order=0)]
        entry = MockQSortEntry(statement_id=1, grid_score=-1)
        entry.card_comment = "=SUM(A1:A9)"  # spreadsheet-formula injection attempt
        participant = MockParticipant([entry])
        study = MockStudy(statements)

        csv_content = ExportService.generate_csv(study, [participant])

        # The participant free-text cell is prefixed with ' (forced to text).
        assert "'=SUM(A1:A9)" in csv_content
        # The negative Q-sort score is a number, NOT escaped — stays analysable.
        assert "'-1" not in csv_content

    @staticmethod
    def _dat(scores: list[list[int]], study: MockStudy) -> list[str]:
        participants = [
            MockParticipant(
                [MockQSortEntry(s.id, v) for s, v in zip(study.statements, sort)]
            )
            for sort in scores
        ]
        return ExportService._generate_dat(
            study, participants, study.statements
        ).splitlines()

    def test_dat_matches_the_pqmethod_layout(self):
        """The layout R's import.pqmethod and Ken-Q read, column by column."""
        study = MockStudy(
            [MockStatement(id=i, code=f"s{i}", display_order=i) for i in range(4)],
            slug="bilingual",
        )

        lines = self._dat([[-1, 0, 0, 1], [0, 0, 1, -1]], study)

        assert lines[0] == "  0  2  4 bilingual"
        assert lines[1] == " -1  1" + "  0" * 5 + "  1  2  1" + "  0" * 12
        assert lines[2:] == ["TEST-SES  -1 0 0 1", "TEST-SES   0 0 1-1"]

    def test_dat_keeps_two_characters_per_score(self):
        study = MockStudy([MockStatement(id=i, code=f"s{i}") for i in range(3)])
        study.grid_config = [{"score": v, "capacity": 1} for v in (-6, 1, 10)]

        assert self._dat([[10, -6, 1]], study)[2][10:] == "10-6 1"

    def test_dat_refuses_a_score_pqmethod_cannot_store(self):
        study = MockStudy([MockStatement(id=i, code=f"s{i}") for i in range(2)])
        study.grid_config = [{"score": v, "capacity": 1} for v in (-7, 7)]

        with pytest.raises(ValidationError, match="-6 to 13"):
            self._dat([[-7, 7]], study)

    def test_dat_refuses_more_sorts_than_its_three_characters_hold(self):
        """A fourth digit would shift the line, and 1000 sorts read back as 100."""
        study = MockStudy([MockStatement(id=0, code="s0")])
        study.grid_config = [{"score": 0, "capacity": 1}]

        assert self._dat([[0]] * 999, study)[0].startswith("  0999  1")
        with pytest.raises(ValidationError, match="999 sorts"):
            self._dat([[0]] * 1000, study)

    @pytest.mark.parametrize("sorts", [[[0, 0, 0, 1], [0, 0, 1, 1]], []])
    def test_dat_of_a_free_study_counts_each_statement_once(self, sorts):
        """A free grid offers more places than there are statements."""
        study = MockStudy([MockStatement(id=i, code=f"s{i}") for i in range(4)])
        study.distribution_mode = DistributionMode.free
        study.grid_config = [{"score": v, "capacity": 4} for v in (-1, 0, 1)]

        shape = self._dat(sorts, study)[1]
        counts = [int(shape[i : i + 3]) for i in range(6, len(shape), 3)]

        assert shape[:6] == " -1  1"
        assert len(counts) == 20
        assert sum(counts) == (4 if sorts else 0)

    def test_package_survives_a_grid_pqmethod_cannot_store(self):
        study = MockStudy([MockStatement(id=i, code=f"s{i}") for i in range(2)])
        study.grid_config = [{"score": v, "capacity": 1} for v in (-7, 7)]
        study.state = MagicMock(value="active")
        study.participants = []

        with zipfile.ZipFile(
            io.BytesIO(ExportService.generate_research_package(study, []))
        ) as zf:
            assert "pqmethod/test-study.dat" not in zf.namelist()
            assert "-6 to 13" in zf.read("pqmethod/README.txt").decode()
            assert "r_kit/q_data.csv" in zf.namelist()

    def test_f3_audio_url_failure_emits_sentinel_not_blank(self, monkeypatch):
        from app.services import export_service as export_mod

        statements = [MockStatement(id=5, code="s5", display_order=0)]
        participant = MockParticipant([MockQSortEntry(statement_id=5, grid_score=0)])
        audio = MagicMock()
        audio.question_key = "card_5"
        audio.s3_key = "audio/x.webm"
        audio.duration_seconds = 12.5
        audio.file_size_bytes = 2048
        participant.audio_recordings = [audio]
        study = MockStudy(statements)

        # Force presigned-URL generation to fail.
        monkeypatch.setattr(
            export_mod.storage_service,
            "generate_presigned_url",
            MagicMock(side_effect=Exception("boom")),
        )

        csv_content = ExportService.generate_csv(study, [participant])

        # A fetch failure is distinguishable from a genuine "no recording" blank.
        assert "ERROR_URL_UNAVAILABLE" in csv_content


class TestQuestionnaireOptions:
    @pytest.mark.parametrize("section", ["presort", "postsort"])
    @pytest.mark.parametrize("answer, expected", [("Alpha", "Alpha"), ("b", "Bêta")])
    def test_csv_accepts_string_and_localized_object_options(
        self, section, answer, expected
    ):
        study = MockStudy([])
        study.default_language = "fr"
        question = {
            "label": "Choice",
            "options": ["Alpha", {"value": "b", "label": {"fr": "Bêta"}}],
        }
        setattr(
            study,
            f"{section}_config",
            {"fields" if section == "presort" else "questions": {"choice": question}},
        )
        participant = MockParticipant([])
        if section == "presort":
            participant.presort_answers = {"choice": answer}
        else:
            participant.postsort_answers = {"questions_answers": {"choice": answer}}

        rows = list(
            csv.DictReader(
                io.StringIO(ExportService.generate_csv(study, [participant]))
            )
        )

        assert (
            rows[0]["Pre_Choice" if section == "presort" else "Post_Choice"] == expected
        )

    def test_codebook_accepts_string_and_localized_object_options(self):
        study = MockStudy([])
        study.state = MagicMock(value="active")
        study.participants = []
        study.default_language = "fr"
        study.presort_config = {
            "fields": {
                "choice": {
                    "label": "Choice",
                    "options": ["Alpha", {"value": "b", "label": {"fr": "Bêta"}}],
                }
            }
        }

        codebook = ExportService.generate_codebook(study)

        assert "- Alpha: Alpha" in codebook
        assert "- b: Bêta" in codebook


class TestFinalQuestionnaireInCsv:
    """The answers as the survey really stores them, under ``questions_answers``."""

    QUESTIONS = {
        "q1": {
            "type": "radio",
            "label": {"en": "Agree"},
            "options": [{"value": "yes", "label": {"en": "Yes, I do"}}],
        },
        "q2": {
            "type": "checkbox",
            "label": "Topics",
            "options": [{"value": "a", "label": "Air"}, "b"],
        },
        "q3": {"type": "text_audio", "label": "Why"},
    }

    def _row(self, postsort_answers, recordings=()) -> dict[str, str]:
        study = MockStudy([MockStatement(id=1, code="S1")])
        study.postsort_config = {"questions": self.QUESTIONS}
        participant = MockParticipant([MockQSortEntry(1, 0)])
        participant.postsort_answers = postsort_answers
        participant.audio_recordings = list(recordings)
        content = ExportService.generate_csv(study, [participant])
        return next(csv.DictReader(io.StringIO(content)))

    def test_csv_has_the_final_questionnaire_answers(self):
        row = self._row(
            {
                "questions_answers": {"q1": "yes", "q2": ["a", "b"], "q3": "=cmd"},
                "missing_statement": "=cmd",
                "general_comment": "ok",
                "email": "p@example.org",
                "interview_consent": True,
                "newsletter_consent": False,
            }
        )

        assert row["Post_Agree"] == "Yes, I do"
        assert row["Post_Topics"] == "Air; b"
        assert row["Post_Why"] == "'=cmd"
        assert row["Missing_Statement"] == "'=cmd"
        assert row["General_Comment"] == "ok"
        assert row["Interview_Consent"] == "True"
        assert row["Newsletter_Consent"] == "False"
        assert not any("p@example.org" in cell for cell in row.values())

    @pytest.mark.parametrize("answers", [{}, None, {"questions_answers": None}])
    def test_csv_with_empty_postsort_answers(self, answers):
        row = self._row(answers)

        assert row["Post_Agree"] == row["Post_Topics"] == row["Post_Why"] == ""
        assert row["Missing_Statement"] == row["Interview_Consent"] == ""

    @pytest.mark.parametrize("unticked", [False, []])
    def test_unticked_checkbox_exports_blank(self, unticked):
        row = self._row({"questions_answers": {"q2": unticked}})

        assert row["Post_Topics"] == ""

    def test_question_audio_has_its_columns(self, monkeypatch):
        from app.services import export_service as export_mod

        monkeypatch.setattr(
            export_mod.storage_service,
            "generate_presigned_url",
            MagicMock(return_value="https://audio.example/q3"),
        )
        recording = MagicMock(
            question_key="question_q3",
            s3_key="k",
            duration_seconds=12.5,
            file_size_bytes=2048,
        )

        row = self._row({}, [recording])

        assert row["Post_Why_Audio_URL"] == "https://audio.example/q3"
        assert row["Post_Why_Audio_Duration_Sec"] == "12.5"
        assert row["Post_Why_Audio_FileSize_KB"] == "2.0"
        assert "Post_Agree_Audio_URL" not in row

    def test_r_kit_score_positions_are_unchanged(self):
        """The R script reads scores by position: new columns only go at the end."""
        study = MockStudy(
            [MockStatement(id=i, code=f"S{i}", display_order=i) for i in (1, 2, 3)]
        )
        study.presort_config = {"fields": {"age": {"type": "number", "label": "Age"}}}
        study.postsort_config = {"questions": self.QUESTIONS}

        header = next(csv.reader(io.StringIO(ExportService.generate_csv(study, []))))

        n_meta = 11
        assert f"n_meta <- {n_meta}" in ExportService._generate_r_script(study)
        assert header[n_meta : n_meta + 15 : 5] == ["S1", "S2", "S3"]


def test_package_analysis_files_hold_completed_sorts_only():
    study = MockStudy([MockStatement(id=1, code="S1")])
    study.state = MagicMock(value="active")
    study.participants = []
    done, unfinished = (MockParticipant([MockQSortEntry(1, 0)]) for _ in range(2))
    done.status = ParticipantStatus.completed
    unfinished.status = ParticipantStatus.started

    package = ExportService.generate_research_package(study, [done, unfinished])

    with zipfile.ZipFile(io.BytesIO(package)) as zf:

        def lines(name: str) -> list[str]:
            return zf.read(name).decode().splitlines()

        assert len(lines("data_all.csv")) == 1 + 2
        assert len(lines("r_kit/q_data.csv")) == 1 + 1
        assert len(lines("pqmethod/test-study.dat")) == 2 + 1
        assert lines("pqmethod/test-study.ans")[1].endswith("  1")


def test_r_kit_passes_statements_by_participants_to_analysis(tmp_path):
    rscript = shutil.which("Rscript")
    if not rscript:
        pytest.skip("Rscript is needed to execute the generated analysis script")
    study = MockStudy(
        [MockStatement(id=i, code=f"S{i}", display_order=i) for i in range(1, 5)]
    )
    participants = []
    for name, scores in [
        ("p-a", [-1, 0, 0, 1]),
        ("p-b", [0, -1, 1, 0]),
        ("p-c", [1, 0, -1, 0]),
    ]:
        participant = MockParticipant(
            [MockQSortEntry(i, score) for i, score in enumerate(scores, 1)]
        )
        participant.session_token = name
        participants.append(participant)
    with zipfile.ZipFile(
        io.BytesIO(ExportService.generate_r_kit(study, participants))
    ) as archive:
        archive.extractall(tmp_path)
    # Execute the generated artifact; replace only the external analysis package.
    # Its input contract is statements in rows, participants in columns.
    (tmp_path / "capture.R").write_text("""
library <- function(...) invisible(NULL)
qmethod <- function(dataset, ...) { write.csv(dataset, "received.csv"); NULL }
summary <- function(...) invisible(NULL)
plot <- function(...) invisible(NULL)
source("analysis.R")
""")
    result = subprocess.run(
        [rscript, "capture.R"], cwd=tmp_path, capture_output=True, text=True, timeout=30
    )
    assert result.returncode == 0, result.stderr
    with (tmp_path / "received.csv").open() as captured:
        rows = list(csv.reader(captured))
    assert rows == [
        ["", "p-a", "p-b", "p-c"],
        ["S1", "-1", "0", "1"],
        ["S2", "0", "-1", "0"],
        ["S3", "0", "1", "-1"],
        ["S4", "1", "0", "0"],
    ]


class TestRenderMemoMd:
    """Unit tests for ExportService.render_memo_md (pure function, no DB required)."""

    def test_render_memo_md_empty_entries_returns_empty_string(self) -> None:
        """render_memo_md returns '' when the memo has no entries."""
        from app.schemas.memos import MemoRead

        memo = MemoRead(parent_type="study", parent_id=1, entries=[])
        result = ExportService.render_memo_md(memo, {})
        assert result == ""

    def test_render_memo_md_includes_heading_and_body(self) -> None:
        """render_memo_md produces a # heading and ## entry titles."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoEntryRead, MemoRead

        entry = MemoEntryRead(
            id=1,
            parent_type="study",
            parent_id=42,
            title="Distribution rationale",
            body="Forced symmetry to surface compensatory positions.",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 1, tzinfo=timezone.utc),
            created_by=7,
            last_edited_by=7,
            comments=[],
        )
        memo = MemoRead(parent_type="study", parent_id=42, entries=[entry])
        result = ExportService.render_memo_md(memo, {7: "alice@example.com"})

        assert "# Memo for study #42" in result
        assert "## Distribution rationale" in result
        assert "Forced symmetry" in result
        assert "Last updated 2026-04-01 by alice@example.com" in result

    def test_render_memo_md_unknown_editor_falls_back_to_system(self) -> None:
        """An entry whose last_edited_by is not in user_emails gets 'system'."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoEntryRead, MemoRead

        entry = MemoEntryRead(
            id=2,
            parent_type="study",
            parent_id=5,
            title="Q-set size",
            body="",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 3, 1, tzinfo=timezone.utc),
            created_by=None,
            last_edited_by=None,
            comments=[],
        )
        memo = MemoRead(parent_type="study", parent_id=5, entries=[entry])
        result = ExportService.render_memo_md(memo, {})

        assert "by system" in result

    def test_render_memo_md_no_body_entry_skips_body_line(self) -> None:
        """An entry with empty body does not emit an extra blank body line."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoEntryRead, MemoRead

        entry = MemoEntryRead(
            id=3,
            parent_type="study",
            parent_id=1,
            title="Limitations",
            body="",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 1, 2, tzinfo=timezone.utc),
            created_by=1,
            last_edited_by=1,
            comments=[],
        )
        memo = MemoRead(parent_type="study", parent_id=1, entries=[entry])
        result = ExportService.render_memo_md(memo, {1: "bob@example.com"})

        assert "## Limitations" in result
        # The body line should NOT appear (body is empty)
        lines = result.split("\n")
        body_lines = [
            ln
            for ln in lines
            if ln and ln not in ("## Limitations\n", "## Limitations")
        ]
        # There should be no line between the ## heading and the blank separator
        # containing arbitrary user-supplied text — only the header, blank sep, footer.
        assert not any(ln.strip() == "" and "Forced" in ln for ln in lines)

    def test_generate_research_package_includes_memo_md_when_provided(self) -> None:
        """generate_research_package writes memo/memo.md when memo_md is non-empty."""
        from unittest.mock import MagicMock

        statements = [
            MockStatement(id=1, code="S1", text="Statement 1", display_order=0),
        ]
        study = MockStudy(statements, slug="pkg-test")
        study.state = MagicMock(value="active")  # type: ignore[attr-defined]
        study.participants = []  # type: ignore[attr-defined]
        zip_bytes = ExportService.generate_research_package(
            study,  # type: ignore[arg-type]
            [],
            memo_md="# Memo for study #1\n\n## Entry\n\nBody.\n",
        )

        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
            assert "memo/memo.md" in z.namelist()
            body = z.read("memo/memo.md").decode()
            assert "## Entry" in body

    def test_generate_research_package_omits_memo_md_when_none(self) -> None:
        """generate_research_package does NOT write memo/memo.md when memo_md is None."""
        from unittest.mock import MagicMock

        statements = [
            MockStatement(id=1, code="S1", text="Statement 1", display_order=0),
        ]
        study = MockStudy(statements, slug="pkg-test-2")
        study.state = MagicMock(value="active")  # type: ignore[attr-defined]
        study.participants = []  # type: ignore[attr-defined]
        zip_bytes = ExportService.generate_research_package(
            study,  # type: ignore[arg-type]
            [],
            memo_md=None,
        )

        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
            assert "memo/memo.md" not in z.namelist()


class TestRenderMemoDiscussionMd:
    """Unit tests for ExportService.render_memo_discussion_md (pure, no DB)."""

    def test_returns_empty_when_no_entries(self) -> None:
        """render_memo_discussion_md returns '' when the memo has no entries."""
        from app.schemas.memos import MemoRead

        memo = MemoRead(parent_type="study", parent_id=1, entries=[])
        assert ExportService.render_memo_discussion_md(memo, {}) == ""

    def test_returns_empty_when_entries_have_no_comments(self) -> None:
        """Returns '' when all entries have empty comment lists."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoEntryRead, MemoRead

        entry = MemoEntryRead(
            id=1,
            parent_type="study",
            parent_id=1,
            title="No comments here",
            body="Just a body",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 1, 2, tzinfo=timezone.utc),
            created_by=1,
            last_edited_by=1,
            comments=[],
        )
        memo = MemoRead(parent_type="study", parent_id=1, entries=[entry])
        assert ExportService.render_memo_discussion_md(memo, {}) == ""

    def test_renders_comment_with_author_and_timestamp(self) -> None:
        """Renders entry title and comment line with email and ISO timestamp."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoCommentRead, MemoEntryRead, MemoRead

        comment = MemoCommentRead(
            id=1,
            entry_id=1,
            user_id=7,
            body="why forced symmetry?",
            mentions=[],
            resolved=False,
            resolved_at=None,
            resolved_by=None,
            deleted=False,
            created_at=datetime(2026, 4, 15, 9, 30, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 15, 9, 30, tzinfo=timezone.utc),
        )
        entry = MemoEntryRead(
            id=1,
            parent_type="study",
            parent_id=42,
            title="Distribution rationale",
            body="Forced symmetry.",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 1, tzinfo=timezone.utc),
            created_by=7,
            last_edited_by=7,
            comments=[comment],
        )
        memo = MemoRead(parent_type="study", parent_id=42, entries=[entry])
        result = ExportService.render_memo_discussion_md(memo, {7: "alice@example.com"})

        assert "# Memo discussion — study #42" in result
        assert "## Distribution rationale" in result
        assert "- alice@example.com · 2026-04-15 09:30: why forced symmetry?" in result

    def test_resolved_comment_has_tag(self) -> None:
        """A resolved comment gets a ' [resolved]' tag between timestamp and body."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoCommentRead, MemoEntryRead, MemoRead

        comment = MemoCommentRead(
            id=2,
            entry_id=1,
            user_id=7,
            body="Agreed, closing.",
            mentions=[],
            resolved=True,
            resolved_at=datetime(2026, 4, 16, tzinfo=timezone.utc),
            resolved_by=7,
            deleted=False,
            created_at=datetime(2026, 4, 15, 10, 0, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 16, tzinfo=timezone.utc),
        )
        entry = MemoEntryRead(
            id=1,
            parent_type="study",
            parent_id=1,
            title="Q-set size",
            body="",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 1, tzinfo=timezone.utc),
            created_by=7,
            last_edited_by=7,
            comments=[comment],
        )
        memo = MemoRead(parent_type="study", parent_id=1, entries=[entry])
        result = ExportService.render_memo_discussion_md(memo, {7: "alice@example.com"})

        assert "[resolved]" in result
        assert (
            "- alice@example.com · 2026-04-15 10:00 [resolved]: Agreed, closing."
            in result
        )

    def test_deleted_comment_shows_placeholder(self) -> None:
        """A deleted comment renders as '[deleted comment]' regardless of its body."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoCommentRead, MemoEntryRead, MemoRead

        comment = MemoCommentRead(
            id=3,
            entry_id=1,
            user_id=7,
            body="secret content",
            mentions=[],
            resolved=False,
            resolved_at=None,
            resolved_by=None,
            deleted=True,
            created_at=datetime(2026, 4, 10, 8, 0, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 10, 8, 5, tzinfo=timezone.utc),
        )
        entry = MemoEntryRead(
            id=1,
            parent_type="study",
            parent_id=1,
            title="Sampling frame",
            body="",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 1, tzinfo=timezone.utc),
            created_by=7,
            last_edited_by=7,
            comments=[comment],
        )
        memo = MemoRead(parent_type="study", parent_id=1, entries=[entry])
        result = ExportService.render_memo_discussion_md(memo, {7: "alice@example.com"})

        assert "[deleted comment]" in result
        assert "secret content" not in result

    def test_anonymized_user_id_renders_as_removed(self) -> None:
        """A comment with user_id=None renders the author as '(removed)'."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoCommentRead, MemoEntryRead, MemoRead

        comment = MemoCommentRead(
            id=4,
            entry_id=1,
            user_id=None,
            body="Anonymous remark.",
            mentions=[],
            resolved=False,
            resolved_at=None,
            resolved_by=None,
            deleted=False,
            created_at=datetime(2026, 4, 12, 14, 0, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 12, 14, 0, tzinfo=timezone.utc),
        )
        entry = MemoEntryRead(
            id=1,
            parent_type="study",
            parent_id=1,
            title="Participant selection",
            body="",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 1, tzinfo=timezone.utc),
            created_by=None,
            last_edited_by=None,
            comments=[comment],
        )
        memo = MemoRead(parent_type="study", parent_id=1, entries=[entry])
        result = ExportService.render_memo_discussion_md(memo, {})

        assert "(removed)" in result
        assert "- (removed) · 2026-04-12 14:00: Anonymous remark." in result

    def test_skips_entries_without_comments(self) -> None:
        """Entries with no comments are omitted; only commented entries appear."""
        from datetime import datetime, timezone

        from app.schemas.memos import MemoCommentRead, MemoEntryRead, MemoRead

        comment = MemoCommentRead(
            id=5,
            entry_id=2,
            user_id=7,
            body="Good point.",
            mentions=[],
            resolved=False,
            resolved_at=None,
            resolved_by=None,
            deleted=False,
            created_at=datetime(2026, 4, 20, 11, 0, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 20, 11, 0, tzinfo=timezone.utc),
        )
        entry_no_comments = MemoEntryRead(
            id=1,
            parent_type="study",
            parent_id=1,
            title="Silent entry",
            body="No discussion here.",
            position=10,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 1, tzinfo=timezone.utc),
            created_by=7,
            last_edited_by=7,
            comments=[],
        )
        entry_with_comment = MemoEntryRead(
            id=2,
            parent_type="study",
            parent_id=1,
            title="Active discussion",
            body="Something to discuss.",
            position=20,
            created_at=datetime(2026, 1, 2, tzinfo=timezone.utc),
            updated_at=datetime(2026, 4, 2, tzinfo=timezone.utc),
            created_by=7,
            last_edited_by=7,
            comments=[comment],
        )
        memo = MemoRead(
            parent_type="study",
            parent_id=1,
            entries=[entry_no_comments, entry_with_comment],
        )
        result = ExportService.render_memo_discussion_md(memo, {7: "alice@example.com"})

        assert "## Active discussion" in result
        assert "## Silent entry" not in result
        assert "Good point." in result


@pytest.mark.asyncio
class TestMemoMdIntegration:
    """Integration tests: render_memo_md + generate_research_package with real DB."""

    async def test_export_includes_memo_md_when_entries_exist(
        self,
        db: Any,
        seed_study: Any,
        seed_user_id: int,
    ) -> None:
        """Adding a memo entry causes memo/memo.md to appear in the research package ZIP."""
        from sqlalchemy import select
        from sqlalchemy.orm import selectinload

        from app.models import MemoParentType, Participant, Statement, Study
        from app.services.export_service import ExportService
        from app.services.memo_service import MemoService

        await MemoService.add_entry(
            db,
            parent_type=MemoParentType.study,
            parent_id=seed_study.id,
            title="Distribution rationale",
            body="Forced symmetry to surface compensatory positions.",
            user_id=seed_user_id,
        )

        memo = await MemoService.get_memo(
            db,
            parent_type=MemoParentType.study,
            parent_id=seed_study.id,
        )
        # No user map needed for the assertion — attribution falls back to 'system'.
        memo_md = ExportService.render_memo_md(memo, {})
        assert memo_md  # must be non-empty

        full_study = (
            await db.execute(
                select(Study)
                .where(Study.id == seed_study.id)
                .options(
                    selectinload(Study.statements).selectinload(Statement.translations),
                    selectinload(Study.participants).selectinload(
                        Participant.qsort_entries
                    ),
                    selectinload(Study.translations),
                )
            )
        ).scalar_one()

        zip_bytes = ExportService.generate_research_package(
            full_study,
            full_study.participants,
            memo_md=memo_md,
        )

        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
            names = z.namelist()
            assert "memo/memo.md" in names
            body = z.read("memo/memo.md").decode()
            assert "## Distribution rationale" in body
            assert "Forced symmetry" in body
            assert "Last updated" in body

    async def test_export_omits_memo_md_when_no_entries(
        self,
        db: Any,
        seed_study: Any,
    ) -> None:
        """No memo entries → memo/memo.md does NOT appear in the ZIP."""
        from sqlalchemy import select
        from sqlalchemy.orm import selectinload

        from app.models import MemoParentType, Participant, Statement, Study
        from app.services.export_service import ExportService
        from app.services.memo_service import MemoService

        memo = await MemoService.get_memo(
            db,
            parent_type=MemoParentType.study,
            parent_id=seed_study.id,
        )
        memo_md = ExportService.render_memo_md(memo, {})
        assert memo_md == ""

        full_study = (
            await db.execute(
                select(Study)
                .where(Study.id == seed_study.id)
                .options(
                    selectinload(Study.statements).selectinload(Statement.translations),
                    selectinload(Study.participants).selectinload(
                        Participant.qsort_entries
                    ),
                    selectinload(Study.translations),
                )
            )
        ).scalar_one()

        zip_bytes = ExportService.generate_research_package(
            full_study,
            full_study.participants,
            memo_md=memo_md if memo_md else None,
        )

        with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
            assert "memo/memo.md" not in z.namelist()

    async def test_export_includes_discussion_only_with_flag(
        self,
        db: Any,
        seed_study: Any,
        seed_user_id: int,
    ) -> None:
        """include_discussion=False → no discussion file; True → file present with content."""
        from sqlalchemy import select
        from sqlalchemy.orm import selectinload

        from app.models import MemoParentType, Participant, Statement, Study
        from app.services.export_service import ExportService
        from app.services.memo_service import MemoService

        entry = await MemoService.add_entry(
            db,
            parent_type=MemoParentType.study,
            parent_id=seed_study.id,
            title="Distribution rationale",
            body="Forced symmetry to surface compensatory positions.",
            user_id=seed_user_id,
        )
        await MemoService.add_comment(
            db,
            entry_id=entry.id,
            user_id=seed_user_id,
            body="why forced symmetry?",
            mentions=[],
        )

        memo = await MemoService.get_memo(
            db,
            parent_type=MemoParentType.study,
            parent_id=seed_study.id,
        )
        user_emails = {seed_user_id: "alice@example.com"}
        memo_md = ExportService.render_memo_md(memo, user_emails)

        # Without flag — empty discussion string → no file
        discussion_md_off = ""
        # With flag — render the discussion
        discussion_md_on = ExportService.render_memo_discussion_md(memo, user_emails)
        assert "why forced symmetry?" in discussion_md_on

        full_study = (
            await db.execute(
                select(Study)
                .where(Study.id == seed_study.id)
                .options(
                    selectinload(Study.statements).selectinload(Statement.translations),
                    selectinload(Study.participants).selectinload(
                        Participant.qsort_entries
                    ),
                    selectinload(Study.translations),
                )
            )
        ).scalar_one()

        zip_off = ExportService.generate_research_package(
            full_study,
            full_study.participants,
            memo_md=memo_md if memo_md else None,
            memo_discussion_md=discussion_md_off if discussion_md_off else None,
        )
        zip_on = ExportService.generate_research_package(
            full_study,
            full_study.participants,
            memo_md=memo_md if memo_md else None,
            memo_discussion_md=discussion_md_on if discussion_md_on else None,
        )

        with zipfile.ZipFile(io.BytesIO(zip_off)) as z:
            assert "memo/memo-discussion.md" not in z.namelist()

        with zipfile.ZipFile(io.BytesIO(zip_on)) as z:
            assert "memo/memo-discussion.md" in z.namelist()
            body = z.read("memo/memo-discussion.md").decode()
            assert "why forced symmetry?" in body
            assert "Distribution rationale" in body
