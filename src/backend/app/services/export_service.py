"""Service for exporting study results in various formats."""

import csv
import io
import logging
import zipfile
from datetime import datetime
from typing import TYPE_CHECKING, Any, TypedDict

import numpy as np

from ..exceptions import ValidationError
from ..models import (
    DistributionMode,
    Participant,
    ParticipantStatus,
    Statement,
    Study,
)
from ..schemas.memos import MemoRead
from .analysis_service import _distribution_from_grid_config, mean_sort_distribution
from .storage_service import storage_service

if TYPE_CHECKING:
    from ..types.wire import StudyDump

logger = logging.getLogger(__name__)

# Without it Excel reads a UTF-8 CSV as Latin-1 and breaks the accents. Not for the
# R-Kit: read.csv would put it in the first column's name.
BYTE_ORDER_MARK = "\ufeff"

# The scores the second line of a PQMethod .dat has a column for.
_DAT_SCORES = range(-6, 14)


class _AudioMapEntry(TypedDict):
    """Audio metadata built in generate_csv for a single audio recording."""

    url: str
    duration: float | None
    size_kb: float


def _csv_safe(value: str) -> str:
    """Neutralize spreadsheet formula injection in a free-text CSV cell.

    A cell beginning with ``= + - @`` (or a leading tab / carriage return) is
    interpreted as a formula by Excel / Google Sheets; prefixing it with an
    apostrophe forces it to be read as text. Applied ONLY to participant- or
    admin-controlled FREE-TEXT cells (card comments, presort/postsort answers,
    discard reasons, statement text) — NOT to numeric / system cells such as
    Q-sort scores, which legitimately start with '-' and must stay numeric for
    downstream analysis (audit F1).
    """
    if value and value[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + value
    return value


class ExportService:
    """Service for exporting study results."""

    @staticmethod
    def generate_csv(study: Study, participants: list[Participant]) -> str:
        """Generates a CSV string of participant data and Q-sort scores."""
        output = io.StringIO()
        writer = csv.writer(output)

        # Use study's default language for headers/labels if available, else English
        header_lang = study.default_language or "en"

        # Helper to get human label for a question ID or option value from config.
        # presort_config / postsort_config are study-author-defined question schemas
        # with an open-ended structure (field IDs, label dicts, option lists, …).
        # TypedDict is not appropriate here; dict[str, Any] is structurally required.
        def get_label(config_dict: dict[str, Any], q_id: str, lang: str = "en") -> str:  # type: ignore[explicit-any]
            q_config = config_dict.get(q_id, {})
            label_obj = q_config.get("label", q_id)
            if isinstance(label_obj, dict):
                return str(
                    label_obj.get(lang)
                    or label_obj.get("en")
                    or next(iter(label_obj.values()), q_id)
                )
            return str(label_obj)

        def get_value_label(  # type: ignore[explicit-any]
            config_dict: dict[str, Any], q_id: str, value: object, lang: str = "en"
        ) -> str:
            """Resolves internal value (like 'm') to its label (like 'Male')."""
            if value is None or value == "":
                return ""

            q_config = config_dict.get(q_id, {})
            if isinstance(value, list):
                return "; ".join(
                    get_value_label(config_dict, q_id, v, lang) for v in value
                )
            # Older sessions stored ``False`` for a checkbox question left empty.
            if value is False and q_config.get("type") == "checkbox":
                return ""
            options = q_config.get("options", [])
            if not options:
                return str(value)

            # Look for option by 'value' or 'id'
            for opt in options:
                if isinstance(opt, str):
                    if opt == str(value):
                        return opt
                    continue
                if str(opt.get("value")) == str(value) or str(opt.get("id")) == str(
                    value
                ):
                    label_obj = opt.get("label", value)
                    if isinstance(label_obj, dict):
                        return str(
                            label_obj.get(lang)
                            or label_obj.get("en")
                            or next(iter(label_obj.values()), value)
                        )
                    return str(label_obj)
            return str(value)

        # 1. Resolve Configs
        presort_fields = (study.presort_config or {}).get("fields", {})

        postsort_fields = (study.postsort_config or {}).get("questions", {})

        # 2. Header Construction
        sorted_statements = sorted(study.statements, key=lambda s: s.display_order)

        header = [
            "Participant_UID",
            "Confirmation_Code",
            "Language",
            "Status",
            "Submitted_At",
            "Duration_Seconds",
            "IP_Hash",
            "User_Agent",
            "Is_Discarded",
            "Discard_Reason",
        ]

        # Add Presort questions with labels
        presort_keys = list(presort_fields.keys())
        header.extend(
            [f"Pre_{get_label(presort_fields, k, header_lang)}" for k in presort_keys]
        )

        # Add Statement Scores + Card Comments + Audio
        for s in sorted_statements:
            header.append(s.code)  # Score
            header.append(f"{s.code}_Comment")  # Text comment
            header.append(f"{s.code}_Audio_URL")  # Audio presigned URL
            header.append(f"{s.code}_Audio_Duration_Sec")  # Audio duration
            header.append(f"{s.code}_Audio_FileSize_KB")  # Audio file size

        # Add Postsort questions with labels
        postsort_keys = list(postsort_fields.keys())
        header.extend(
            [
                f"Post_{get_label(postsort_fields, k, header_lang)}"
                for k in postsort_keys
            ]
        )

        # Add audio columns for postsort questions (missing_statement, etc.)
        # Check if audio is enabled in config
        audio_enabled = False
        if study.postsort_config and isinstance(study.postsort_config, dict):
            audio_config = study.postsort_config.get("audio", {})
            audio_enabled = audio_config.get("enabled", False)

        if audio_enabled:
            # Add columns for questions that might have audio recordings
            header.extend(
                [
                    "Missing_Statement_Audio_URL",
                    "Missing_Statement_Audio_Duration_Sec",
                    "Missing_Statement_Audio_FileSize_KB",
                ]
            )

        # Added last: the R-Kit script reads the columns above by position.
        audio_questions = [
            k for k in postsort_keys if postsort_fields[k].get("type") == "text_audio"
        ]
        for k in audio_questions:
            label = get_label(postsort_fields, k, header_lang)
            header.extend(
                [
                    f"Post_{label}_Audio_URL",
                    f"Post_{label}_Audio_Duration_Sec",
                    f"Post_{label}_Audio_FileSize_KB",
                ]
            )
        header.extend(
            [
                "Missing_Statement",
                "General_Comment",
                "Interview_Consent",
                "Newsletter_Consent",
            ]
        )

        writer.writerow(header)

        # 3. Rows
        for p in participants:
            duration = None
            if p.submitted_at and p.consented_at:
                duration = int((p.submitted_at - p.consented_at).total_seconds())

            row = [
                str(p.session_token),
                p.confirmation_code or "",
                p.language_used,
                p.status.value,
                p.submitted_at.isoformat() if p.submitted_at else "",
                str(duration) if duration is not None else "",
                p.ip_address or "",
                p.user_agent or "",
                "True" if p.is_discarded else "False",
                _csv_safe(p.discard_reason or ""),
            ]

            # Presort
            for k in presort_keys:
                val = p.presort_answers.get(k)
                row.append(
                    _csv_safe(get_value_label(presort_fields, k, val, header_lang))
                )

            # Build audio recordings map by question_key
            audio_map: dict[str, _AudioMapEntry] = {}
            for audio_rec in p.audio_recordings:
                # Generate fresh presigned URL (valid for 24 hours, matching
                # the bulk dump export in study_data_service.py).
                try:
                    presigned_url = storage_service.generate_presigned_url(
                        audio_rec.s3_key, expiration=86400
                    )
                    audio_map[audio_rec.question_key] = _AudioMapEntry(
                        url=presigned_url,
                        duration=audio_rec.duration_seconds,
                        size_kb=round(audio_rec.file_size_bytes / 1024, 2),
                    )
                except Exception as e:
                    # Log but don't fail the export. Still record a sentinel entry
                    # so a fetch failure (URL unavailable) is distinguishable from a
                    # genuine "no recording" empty cell (audit F3) — the row keeps
                    # the known duration/size.
                    logger.warning(
                        "Failed to generate presigned URL for %s: %s",
                        audio_rec.s3_key,
                        e,
                    )
                    audio_map[audio_rec.question_key] = _AudioMapEntry(
                        url="ERROR_URL_UNAVAILABLE",
                        duration=audio_rec.duration_seconds,
                        size_kb=round(audio_rec.file_size_bytes / 1024, 2),
                    )

            def audio_cells(
                key: str, recordings: dict[str, _AudioMapEntry] = audio_map
            ) -> list[str]:
                """URL, duration and size of one recording, blank without one."""
                audio = recordings.get(key)
                if not audio:
                    return ["", "", ""]
                return [
                    audio["url"],
                    str(audio["duration"]) if audio["duration"] else "",
                    str(audio["size_kb"]),
                ]

            # Build card comments map from qsort_entries
            comments_map = {
                entry.statement_id: entry.card_comment or ""
                for entry in p.qsort_entries
            }

            # Q-Sort Scores + Card Comments + Audio
            scores_map = {
                entry.statement_id: entry.grid_score for entry in p.qsort_entries
            }
            for s in sorted_statements:
                # Score
                score = scores_map.get(s.id)
                row.append(str(score) if score is not None else "")

                # Text Comment (participant free text — neutralise formulas)
                comment = comments_map.get(s.id, "")
                row.append(_csv_safe(comment))

                # Audio (URL, Duration, FileSize)
                row.extend(audio_cells(f"card_{s.id}"))

            # Postsort
            postsort = p.postsort_answers or {}
            questions_answers = postsort.get("questions_answers") or {}
            for k in postsort_keys:
                val = questions_answers.get(k)
                row.append(
                    _csv_safe(get_value_label(postsort_fields, k, val, header_lang))
                )

            # Postsort Audio (missing_statement, etc.)
            if audio_enabled:
                row.extend(audio_cells("missing_statement"))

            for k in audio_questions:
                row.extend(audio_cells(f"question_{k}"))
            # The e-mail address stays out: this file is made to be passed around.
            for k in (
                "missing_statement",
                "general_comment",
                "interview_consent",
                "newsletter_consent",
            ):
                val = postsort.get(k)
                row.append("" if val is None else _csv_safe(str(val)))

            writer.writerow(row)

        return output.getvalue()

    @staticmethod
    def generate_pqmethod_zip(study: Study, participants: list[Participant]) -> bytes:
        """Generates a ZIP containing .dat, .sta, and .ans files for PQMethod."""
        zip_buffer = io.BytesIO()

        # Sort statements for consistency across all files
        sorted_statements = sorted(study.statements, key=lambda s: s.display_order)

        with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
            # 1. Generate .sta (Statements)
            sta_content = ExportService._generate_sta(study, sorted_statements)
            zip_file.writestr(f"{study.slug}.sta", sta_content)

            # 2. Generate .dat (Data Matrix)
            dat_content = ExportService._generate_dat(
                study, participants, sorted_statements
            )
            zip_file.writestr(f"{study.slug}.dat", dat_content)

            # 3. Generate .ans (Project Info)
            ans_content = ExportService._generate_ans(study, participants)
            zip_file.writestr(f"{study.slug}.ans", ans_content)

        return zip_buffer.getvalue()

    @staticmethod
    def generate_r_kit(study: Study, participants: list[Participant]) -> bytes:
        """Generates a ZIP containing CSV data and an R analysis script."""
        zip_buffer = io.BytesIO()

        with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
            # 1. The Data CSV
            csv_content = ExportService.generate_csv(study, participants)
            zip_file.writestr("q_data.csv", csv_content)

            # 2. The R Script
            r_script = ExportService._generate_r_script(study)
            zip_file.writestr("analysis.R", r_script)

        return zip_buffer.getvalue()

    @staticmethod
    def render_memo_md(memo: MemoRead, user_emails: dict[int, str]) -> str:
        """Render a memo to Markdown for inclusion in the research package.

        `user_emails` maps user_id → email; entries missing from the map
        (or with last_edited_by == None) produce a 'system' attribution.
        Returns an empty string when there are no entries.
        """
        if not memo.entries:
            return ""

        lines: list[str] = []
        lines.append(f"# Memo for {memo.parent_type} #{memo.parent_id}\n")

        for e in memo.entries:
            lines.append(f"## {e.title}\n")
            if e.body:
                lines.append(e.body + "\n")
            lines.append("")

        last = max(memo.entries, key=lambda e: e.updated_at)
        editor_email = user_emails.get(last.last_edited_by or -1, "system")
        lines.append(
            f"\n---\nLast updated {last.updated_at:%Y-%m-%d} by {editor_email}.\n"
        )
        return "\n".join(lines)

    @staticmethod
    def render_memo_discussion_md(
        memo: MemoRead,
        user_emails: dict[int, str],
    ) -> str:
        """Render the memo's discussion threads to Markdown.

        Output structure:
            # Memo discussion — {parent_type} #{parent_id}

            ## {entry title}

            - {author} · {YYYY-MM-DD HH:MM}: {body}
            - {author} · {YYYY-MM-DD HH:MM} [resolved]: {body}
            - {author} · {YYYY-MM-DD HH:MM}: [deleted comment]

        Entries with no comments are skipped. Returns "" if no entries have
        any comments.

        `user_emails` maps user_id → email; missing user_id becomes "(removed)".
        """
        if not memo.entries:
            return ""

        sections: list[str] = []
        has_any_comment = False
        sections.append(f"# Memo discussion — {memo.parent_type} #{memo.parent_id}\n")

        for e in memo.entries:
            if not e.comments:
                continue
            has_any_comment = True
            sections.append(f"## {e.title}\n")
            for c in e.comments:
                ts = c.created_at.strftime("%Y-%m-%d %H:%M")
                author = (
                    user_emails.get(c.user_id, f"user #{c.user_id}")
                    if c.user_id is not None
                    else "(removed)"
                )
                tag = " [resolved]" if c.resolved else ""
                body = "[deleted comment]" if c.deleted else c.body
                sections.append(f"- {author} · {ts}{tag}: {body}")
            sections.append("")

        if not has_any_comment:
            return ""

        return "\n".join(sections)

    @staticmethod
    def generate_research_package(
        study: Study,
        participants: list[Participant],
        full_dump: "StudyDump | None" = None,
        memo_md: str | None = None,
        memo_discussion_md: str | None = None,
    ) -> bytes:
        """Generates a ZIP containing the complete research data package."""
        zip_buffer = io.BytesIO()

        # Unfinished sorts stay in the raw data, not in the files made for analysis.
        completed = [p for p in participants if p.status == ParticipantStatus.completed]

        # Sort statements for consistency
        sorted_statements = sorted(study.statements, key=lambda s: s.display_order)

        with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zip_file:
            # 1. Main Data CSV
            csv_content = ExportService.generate_csv(study, participants)
            zip_file.writestr("data_all.csv", BYTE_ORDER_MARK + csv_content)

            # 2. JSON Dump
            if full_dump:
                import json

                zip_file.writestr("data_all.json", json.dumps(full_dump, indent=2))

            # 3. Codebook (Text)
            codebook = ExportService.generate_codebook(study)
            zip_file.writestr("codebook.txt", codebook)

            # 4. Statements Reference (CSV)
            statements_csv = ExportService.generate_statements_reference(study)
            zip_file.writestr("statements.csv", BYTE_ORDER_MARK + statements_csv)

            # 5. PQMethod formats
            zip_file.writestr(
                f"pqmethod/{study.slug}.sta",
                ExportService._generate_sta(study, sorted_statements),
            )
            try:
                zip_file.writestr(
                    f"pqmethod/{study.slug}.dat",
                    ExportService._generate_dat(study, completed, sorted_statements),
                )
            except ValidationError as e:
                zip_file.writestr("pqmethod/README.txt", e.message)
            zip_file.writestr(
                f"pqmethod/{study.slug}.ans",
                ExportService._generate_ans(study, completed),
            )

            # 6. R-Kit
            zip_file.writestr(
                "r_kit/q_data.csv", ExportService.generate_csv(study, completed)
            )
            zip_file.writestr(
                "r_kit/analysis.R", ExportService._generate_r_script(study)
            )

            # 7. Memo (only when the study has at least one memo entry)
            if memo_md:
                zip_file.writestr("memo/memo.md", memo_md)

            # 8. Memo discussion (opt-in)
            if memo_discussion_md:
                zip_file.writestr("memo/memo-discussion.md", memo_discussion_md)

        return zip_buffer.getvalue()

    @staticmethod
    def generate_codebook(study: Study) -> str:
        """Generates a human-readable text documentation of the study structure."""
        lang = study.default_language or "en"
        lines = [
            f"STUDY CODEBOOK: {study.slug}",
            f"Generated: {datetime.now().isoformat()}",
            "=" * 40,
            "",
            "1. STUDY INFO",
            f"- State: {study.state.value}",
            f"- Default Language: {lang}",
            f"- Participant Count: {len(study.participants)}",
            "",
            "2. SURVEY RADIOS/SELECTS (Internal Keys -> Labels)",
        ]

        configs = [
            ("PRESORT", study.presort_config),
            ("POSTSORT", study.postsort_config),
        ]

        for section, config in configs:
            fields: dict[str, Any] = {}  # type: ignore[explicit-any]
            # presort/postsort config schemas are open-ended (wave 4 territory).
            fields = config.get("fields" if section == "PRESORT" else "questions", {})

            if fields:
                lines.append(f"\n--- {section} ---")
                for q_id, q_cfg in fields.items():
                    if not isinstance(q_cfg, dict):
                        continue
                    label = q_cfg.get("label", q_id)
                    if isinstance(label, dict):
                        label = label.get(lang) or label.get("en") or q_id

                    lines.append(f"Field: {q_id}")
                    lines.append(f"  Label: {label}")

                    options = q_cfg.get("options", [])
                    if options:
                        lines.append("  Options:")
                        for opt in options:
                            if isinstance(opt, str):
                                lines.append(f"    - {opt}: {opt}")
                                continue
                            opt_val = opt.get("id") or opt.get("value")
                            opt_label = opt.get("label", opt_val)
                            if isinstance(opt_label, dict):
                                opt_label = (
                                    opt_label.get(lang)
                                    or opt_label.get("en")
                                    or opt_val
                                )
                            lines.append(f"    - {opt_val}: {opt_label}")
                    lines.append("")

        lines.append("3. STATEMENTS REFERENCE")
        for s in sorted(study.statements, key=lambda x: x.display_order):
            lines.append(f"Code: {s.code}")
            for t in s.translations:
                lines.append(f"  [{t.language_code}] {t.text.replace('\n', ' ')}")
            lines.append("")

        return "\n".join(lines)

    @staticmethod
    def generate_statements_reference(study: Study) -> str:
        """Generates a CSV mapping statement codes to all their translations."""
        output = io.StringIO()
        writer = csv.writer(output)

        # Languages present in the study
        langs = sorted(
            list(
                set(
                    trans.language_code
                    for s in study.statements
                    for trans in s.translations
                )
            )
        )

        header = ["Statement_Code"] + [f"Text_{lang_code}" for lang_code in langs]
        writer.writerow(header)

        for statement in sorted(study.statements, key=lambda x: x.display_order):
            row = [_csv_safe(statement.code)]
            trans_map = {
                trans.language_code: trans.text.replace("\n", " ")
                for trans in statement.translations
            }
            for lang_code in langs:
                row.append(_csv_safe(trans_map.get(lang_code, "")))
            writer.writerow(row)

        return output.getvalue()

    @staticmethod
    def _generate_sta(study: Study, statements: list[Statement]) -> str:
        """Generates .sta file content (Statement list)."""
        lines = []
        lang = study.default_language or "en"
        for s in statements:
            # PQMethod expects one statement per line
            text = s.code
            if s.translations:
                # Find translation for study's default language
                translation = next(
                    (t for t in s.translations if t.language_code == lang),
                    s.translations[0],
                )
                text = translation.text
            # Clean text of newlines for stability
            clean_text = text.replace("\n", " ").replace("\r", " ").strip()
            lines.append(clean_text[:80])  # PQMethod limit is often 80 chars
        return "\n".join(lines)

    @staticmethod
    def _generate_ans(study: Study, participants: list[Participant]) -> str:
        """Generates .ans file (PQMethod project configuration)."""
        # Very specific legacy format
        # Line 1: Title (up to 80 chars)
        title = study.slug[:80]
        # Line 2: N_items (3), Format (3? usually 0), N_Participants (3)
        n_items = str(len(study.statements)).rjust(3)
        n_p = str(len(participants)).rjust(3)

        return f"{title}\n{n_items}  0{n_p}\n"

    @staticmethod
    def _generate_dat(
        study: Study,
        participants: list[Participant],
        sorted_statements: list[Statement],
    ) -> str:
        """Generates .dat file content, in the fixed columns PQMethod defines.

        Line 1: "  0", sorts (3), statements (3), title. Line 2: lowest and highest
        score (3 each), then how many statements each score from -6 to 13 takes
        (3 each). Then one line per sort: a name (10) and two characters per score.
        R's import.pqmethod and Ken-Q read the same layout.
        """
        if len(participants) > 999:
            raise ValidationError(
                "The PQMethod format holds 999 sorts at most, and this study has "
                f"{len(participants)}. Use the CSV or the R-Kit instead."
            )

        rows: list[list[int]] = []
        for p in participants:
            scores_map = {
                entry.statement_id: entry.grid_score for entry in p.qsort_entries
            }
            row: list[int] = []
            for s in sorted_statements:
                score = scores_map.get(s.id)
                if score is None:
                    logger.warning(
                        "Participant %s missing score for statement %s — defaulting to 0",
                        p.id,
                        s.id,
                    )
                    score = 0
                row.append(score)
            rows.append(row)

        grid_scores = [int(column["score"]) for column in study.grid_config]
        used = grid_scores + [score for row in rows for score in row]
        if (
            min(used, default=0) < _DAT_SCORES[0]
            or max(used, default=0) > (_DAT_SCORES[-1])
        ):
            raise ValidationError(
                "The PQMethod format only holds scores from "
                f"{_DAT_SCORES[0]} to {_DAT_SCORES[-1]}, and this study goes from "
                f"{min(used)} to {max(used)}. Use the CSV or the R-Kit instead."
            )

        if study.distribution_mode != DistributionMode.free:
            shape = _distribution_from_grid_config(study.grid_config).tolist()
        elif rows:
            shape = mean_sort_distribution(np.array(rows, dtype=np.float64).T).tolist()
        else:
            shape = []

        lines = [
            f"  0{len(rows):3d}{len(sorted_statements):3d} {study.slug[:60]}",
            f"{min(grid_scores, default=0):3d}{max(grid_scores, default=0):3d}"
            + "".join(f"{shape.count(score):3d}" for score in _DAT_SCORES),
        ]
        for p, row in zip(participants, rows):
            # The code shown in the interface, so a line leads back to a person.
            code = str(p.session_token)[:8].upper()
            lines.append(f"{code:10}" + "".join(f"{score:2d}" for score in row))
        return "\n".join(lines)

    @staticmethod
    def _generate_r_script(study: Study) -> str:
        """Generates a dynamic R script for qmethod package."""
        # Calculate actual metadata column count
        n_presort = len((study.presort_config or {}).get("fields", {}))
        n_fixed_meta = 10  # Participant_UID through Discard_Reason
        n_meta = n_fixed_meta + n_presort
        n_items = len(study.statements)

        return f"""# Qualis Automatic Analysis Script
# Required: install.packages("qmethod")

library(qmethod)

# 1. Load Data
data <- read.csv("q_data.csv", check.names = FALSE)

# 2. Extract Q-Sorts
# CSV Structure: {n_meta} metadata columns ({n_fixed_meta} fixed + {n_presort} presort)
# Each statement has 5 columns: score, comment, audio_url, audio_duration, audio_size
# We extract only the score columns (every 5th column starting from first statement)

n_meta <- {n_meta}
n_items <- {n_items}

# Extract only score columns: S1, S2, S3, ... (skipping comments and audio metadata)
score_cols <- seq(n_meta + 1, n_meta + (n_items * 5), by = 5)
q_sorts <- data[, score_cols, drop = FALSE]

# Set row names to participant UIDs
rownames(q_sorts) <- data$Participant_UID

# Set column names to statement codes
statement_cols <- colnames(data)[score_cols]
colnames(q_sorts) <- statement_cols

# qmethod expects statements in rows and participants in columns.
q_sorts <- t(as.matrix(q_sorts))

# 3. Basic Analysis
# Extract 3 factors using varimax rotation (adjust nfactors as needed)
results <- qmethod(q_sorts, nfactors = 3, rotation = "varimax")

# 4. View Summary
summary(results)
plot(results)

# 5. Export Results (uncomment to save)
# write.csv(results$zsc, "factor_z_scores.csv")
# write.csv(results$f_char$characteristics, "factor_characteristics.csv")
# write.csv(results$loa, "factor_loadings.csv")
"""
