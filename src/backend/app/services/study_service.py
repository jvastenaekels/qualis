# Qualis - Open-source platform for conducting Q-methodology research
# Copyright (C) 2025 Julien Vastenekels
# Licensed under the GNU Affero General Public License v3.0 or later.

"""Service layer for core Study operations (config, translations, validation).

Submission and data-export logic live in dedicated services:
- ``submission_service.SubmissionService``
- ``study_data_service.StudyDataService``
"""

import hashlib
import json
import logging
from collections import Counter
from collections.abc import Iterable
from typing import Any, cast
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import flag_modified

from ..exceptions import ConflictError, NotFoundError, ValidationError
from ..models import (
    DistributionMode,
    Participant,
    Statement,
    StatementTranslation,
    Study,
    StudyState,
    StudyTranslation,
)
from ..schemas import StudyCreate, StudyUpdate
from .study_defaults import (
    DEFAULT_PROCESS_STEPS,
    DEFAULT_TRANSLATION_CONTENT,
    build_process_steps,
    build_step_help,
)

logger = logging.getLogger(__name__)

# Re-export constants so ``from app.services.study_service import DEFAULT_PROCESS_STEPS`` keeps working.
__all__ = [
    "StudyService",
    "DEFAULT_PROCESS_STEPS",
    "DEFAULT_TRANSLATION_CONTENT",
]


class StudyService:
    """Core study operations: lookup, translation resolution, config, validation."""

    # ------------------------------------------------------------------
    # Lookup
    # ------------------------------------------------------------------

    @staticmethod
    async def get_study_by_slug(db: AsyncSession, slug: str) -> Study | None:
        """Retrieve a study by its slug with relations loaded."""
        stmt = (
            select(Study)
            .where(Study.slug == slug)
            .options(
                selectinload(Study.translations),
                selectinload(Study.statements).selectinload(Statement.translations),
            )
        )
        result = await db.execute(stmt)
        return cast(Study | None, result.scalar_one_or_none())

    # ------------------------------------------------------------------
    # Create / Update
    # ------------------------------------------------------------------

    @staticmethod
    async def create_study(
        db: AsyncSession, study_in: StudyCreate, project_id: int
    ) -> Study:
        """Create a new study with translations and statements.

        Raises ConflictError if slug already exists.
        """
        # Check slug uniqueness
        existing = await db.execute(select(Study).where(Study.slug == study_in.slug))
        if existing.scalar_one_or_none():
            raise ConflictError("Study with this slug already exists")

        try:
            db_study = Study(
                slug=study_in.slug,
                project_id=project_id,
                state=StudyState.draft,
                grid_config=[col.model_dump() for col in study_in.grid_config],
                presort_config=study_in.presort_config.model_dump(),
                postsort_config=study_in.postsort_config.model_dump(),
                default_language=study_in.default_language
                or (
                    study_in.translations[0].language_code
                    if study_in.translations
                    else "en"
                ),
                show_statement_codes=study_in.show_statement_codes,
                distribution_mode=study_in.distribution_mode,
                rough_sort_enabled=study_in.rough_sort_enabled,
                branding=study_in.branding.model_dump() if study_in.branding else None,
                start_date=study_in.start_date,
                end_date=study_in.end_date,
            )
            db.add(db_study)
            await db.flush()

            logger.debug(
                "Creating study with %d translations", len(study_in.translations)
            )
            for t_in in study_in.translations:
                t_data = t_in.model_dump()
                lang = t_data.get("language_code", "en")
                defaults = DEFAULT_TRANSLATION_CONTENT.get(
                    lang, DEFAULT_TRANSLATION_CONTENT["en"]
                )
                if not t_data.get("process_steps"):
                    t_data["process_steps"] = build_process_steps(
                        rough_sort_enabled=study_in.rough_sort_enabled,
                        locale=lang,
                    )
                for field, value in defaults.items():
                    if not t_data.get(field):
                        if field == "step_help":
                            t_data[field] = build_step_help(
                                rough_sort_enabled=study_in.rough_sort_enabled,
                                locale=lang,
                            )
                        else:
                            t_data[field] = value
                db.add(StudyTranslation(study_id=db_study.id, **t_data))

            for idx, s_in in enumerate(study_in.statements):
                stmt = Statement(
                    study_id=db_study.id, code=s_in.code, display_order=idx
                )
                db.add(stmt)
                await db.flush()
                for st_in in s_in.translations:
                    db.add(
                        StatementTranslation(
                            statement_id=stmt.id,
                            language_code=st_in.language_code,
                            text=st_in.text,
                        )
                    )

            await db.commit()
        except IntegrityError as e:
            await db.rollback()
            logger.error("Integrity check failed during study creation: %s", e)
            raise ConflictError(f"Database integrity check failed: {e}")

        return await StudyService._get_study_or_raise(db, db_study.slug)

    @staticmethod
    async def update_study(
        db: AsyncSession, study: Study, study_update: StudyUpdate
    ) -> Study:
        """Update study configuration (draft only).

        Expects ``study`` to be loaded with translations, statements
        (including Statement.translations), and participants.

        Raises ValidationError, ConflictError as appropriate.
        """
        # Grid config change guard
        if study_update.grid_config is not None:
            new_grid = [col.model_dump() for col in study_update.grid_config]
            if new_grid != study.grid_config:
                if await StudyService._has_real_participants(db, study.id):
                    raise ValidationError(
                        "Cannot modify grid configuration because participants "
                        "have already started the study."
                    )

        # Rough-sort toggle lock: once any participant has gone past consent
        # (last_step_reached > 1) the flow is materialised in their session;
        # flipping the toggle would create inconsistent state.
        if (
            study_update.rough_sort_enabled is not None
            and study_update.rough_sort_enabled != study.rough_sort_enabled
        ):
            count = await StudyService._count_participants_past_consent(db, study.id)
            if count > 0:
                raise ValidationError(
                    f"Cannot change rough_sort_enabled — {count} participant(s) "
                    "have started the survey. Archive or delete those sessions "
                    "before changing this setting."
                )

        # Field-level state guard.
        # Archived is fully read-only. In other non-draft states (active /
        # paused / closed) only the collection-window dates may be tweaked —
        # extending or contracting the window is a legitimate operational
        # need that does not require a state round-trip back to draft.
        if study.state != StudyState.draft:
            update_data = study_update.model_dump(exclude_unset=True)
            attempted = set(update_data) - {"last_updated_at"}
            if study.state == StudyState.archived:
                allowed: set[str] = set()
            else:
                allowed = {"start_date", "end_date"}
            disallowed = attempted - allowed
            if disallowed:
                raise ValidationError(
                    f"Cannot update study in {study.state.value} state. "
                    "Switch it back to draft first."
                )

        # Optimistic locking. Opt-in: a client that sends no last_updated_at
        # gets last-write-wins. A client that does send it is told when the
        # row moved underneath it, in every state — draft included, since
        # draft is where two researchers actually edit the same
        # configuration. The router attaches the current server state to
        # the 409 so the designer can merge instead of overwrite.
        if study_update.last_updated_at and study.updated_at:
            if study.updated_at > study_update.last_updated_at:
                raise ConflictError("Study has been modified by another user.")

        await StudyService._refuse_repeats(db, study, study_update)

        try:
            # Basic fields
            update_data = study_update.model_dump(exclude_unset=True)
            for field, value in update_data.items():
                if field in ["translations", "statements", "grid_config"]:
                    continue
                if field == "access_password" and value is not None:
                    from ..utils.security import get_password_hash_async

                    value = await get_password_hash_async(value)
                setattr(study, field, value)
                if field in ("presort_config", "postsort_config"):
                    # Two dicts are equal whatever their order: say that it moved.
                    flag_modified(study, field)

            # Grid config
            if study_update.grid_config is not None:
                study.grid_config = [
                    col.model_dump() for col in study_update.grid_config
                ]

            # Translations sync
            if study_update.translations is not None:
                StudyService._sync_translations(study, study_update.translations)

            # Statements sync
            if study_update.statements is not None:
                await StudyService._sync_statements(db, study, study_update.statements)

            # Texts and statements live in other tables: the study's own row would not
            # move, and the check above would miss them.
            study.updated_at = func.now()
            await db.commit()
        except IntegrityError as e:
            await db.rollback()
            logger.error("Integrity check failed during study update: %s", e)
            # Not a ConflictError: the designer answers a 409 by merging and saving again.
            raise ValidationError(
                "The study could not be saved: a code, a language or the address "
                "is already used."
            )

        slug = study.slug
        db.expire(study, ["statements"])  # Read them again, in their new order.
        return await StudyService._get_study_or_raise(db, slug)

    @staticmethod
    async def _refuse_repeats(
        db: AsyncSession, study: Study, study_update: StudyUpdate
    ) -> None:
        """Name what is there twice, before anything is written."""

        def refuse(values: Iterable[str], message: str) -> None:
            repeated = [value for value, n in Counter(values).items() if n > 1]
            if repeated:
                raise ValidationError(f"{message}: {', '.join(repeated)}.")

        if study_update.slug and study_update.slug != study.slug:
            taken = await db.scalar(
                select(Study.id).where(Study.slug == study_update.slug)
            )
            if taken is not None:
                raise ValidationError("A study with this address already exists.")
        refuse(
            (t.language_code for t in study_update.translations or []),
            "The study has more than one text in",
        )
        statements = study_update.statements or []
        refuse(
            (s.code for s in statements),
            "Two statements have the same code",
        )
        for statement in statements:
            refuse(
                (t.language_code for t in statement.translations),
                f"Statement {statement.code} has more than one text in",
            )

    @staticmethod
    def _sync_translations(study: Study, translations_in: list[Any]) -> None:
        """Sync study translations: update existing, add new."""
        current_trans = {t.language_code: t for t in study.translations}
        new_trans_list = []
        for t_in in translations_in:
            if t_in.language_code in current_trans:
                t_obj = current_trans[t_in.language_code]
                for k, v in t_in.model_dump().items():
                    setattr(t_obj, k, v)
                new_trans_list.append(t_obj)
            else:
                new_trans_list.append(StudyTranslation(**t_in.model_dump()))
        study.translations = new_trans_list

    @staticmethod
    async def _sync_statements(
        db: AsyncSession, study: Study, statements_in: list[Any]
    ) -> None:
        """Sync study statements: add, update, remove."""
        current_statements = {s.code: s for s in study.statements}
        updated_codes = {s.code for s in statements_in}
        can_sync_structure = not await StudyService._has_real_participants(db, study.id)

        if not can_sync_structure:
            current_codes = {s.code for s in study.statements}
            if updated_codes != current_codes:
                raise ValidationError(
                    "Cannot modify statement structure because participants "
                    "have already started the study."
                )

        # Remove statements not in the update
        if can_sync_structure:
            for code, s_obj in list(current_statements.items()):
                if code not in updated_codes:
                    study.statements.remove(s_obj)
                    await db.delete(s_obj)
                    del current_statements[code]

        # Sync existing and add new
        for idx, s_up in enumerate(statements_in):
            if s_up.code in current_statements:
                target_s = current_statements[s_up.code]
                target_s.display_order = idx
                curr_s_trans = {t.language_code: t for t in target_s.translations}
                new_s_trans_list = []
                for st_in in s_up.translations:
                    if st_in.language_code in curr_s_trans:
                        st_obj = curr_s_trans[st_in.language_code]
                        st_obj.text = st_in.text
                        new_s_trans_list.append(st_obj)
                    else:
                        new_s_trans_list.append(
                            StatementTranslation(
                                statement_id=target_s.id, **st_in.model_dump()
                            )
                        )
                target_s.translations = new_s_trans_list
            elif can_sync_structure:
                new_s = Statement(study_id=study.id, code=s_up.code, display_order=idx)
                db.add(new_s)
                study.statements.append(new_s)
                await db.flush()
                for st_in in s_up.translations:
                    db.add(
                        StatementTranslation(
                            statement_id=new_s.id,
                            language_code=st_in.language_code,
                            text=st_in.text,
                        )
                    )

    @staticmethod
    async def _has_real_participants(db: AsyncSession, study_id: int) -> bool:
        """Check if a study has any participants."""
        result = await db.execute(
            select(func.count(Participant.id)).where(
                Participant.study_id == study_id,
            )
        )
        return (result.scalar() or 0) > 0

    @staticmethod
    async def _count_participants_past_consent(db: AsyncSession, study_id: int) -> int:
        """Count participants whose ``last_step_reached`` is beyond consent.

        Used to lock structural toggles (rough_sort_enabled) once a session
        has been materialised in the participant's flow.
        """
        result = await db.execute(
            select(func.count(Participant.id)).where(
                Participant.study_id == study_id,
                Participant.last_step_reached > 1,
            )
        )
        return result.scalar() or 0

    @staticmethod
    async def _get_study_or_raise(db: AsyncSession, slug: str) -> Study:
        """Fetch study with relationships or raise NotFoundError."""
        study = await StudyService.get_study_by_slug(db, slug)
        if study is None:
            raise NotFoundError("Study")
        return study

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @staticmethod
    def _generate_session_seed(token: str) -> int:
        """Generate deterministic seed from submission token for reproducible randomization"""
        return int(hashlib.sha256(token.encode()).hexdigest()[:8], 16)

    # ------------------------------------------------------------------
    # Translation resolution
    # ------------------------------------------------------------------

    @staticmethod
    def resolve_translation(
        study: Study, requested_lang: str | None
    ) -> tuple[str, StudyTranslation | None]:
        """Logic: Requested Lang -> Default (Study) -> English -> First Available."""
        # 1. Requested
        translation = next(
            (t for t in study.translations if t.language_code == requested_lang), None
        )

        # 2. Default (Study)
        if not translation and study.default_language:
            translation = next(
                (
                    t
                    for t in study.translations
                    if t.language_code == study.default_language
                ),
                None,
            )

        # 3. English
        if not translation:
            translation = next(
                (t for t in study.translations if t.language_code == "en"), None
            )

        # 4. First Available
        if not translation and study.translations:
            translation = study.translations[0]

        # Use study.default_language if no translation found at all, fallback to 'en'
        resolved_lang = (
            translation.language_code
            if translation
            else (study.default_language or "en")
        )
        return resolved_lang, translation

    @staticmethod
    def get_basic_metadata(study: Study, lang: str | None = None) -> dict[str, Any]:
        """Returns minimal robust metadata (title, description) for locked screens."""
        resolved_lang, translation = StudyService.resolve_translation(study, lang)

        # Robust title fallback
        title = getattr(translation, "title", "")
        if not title:
            # Fallback to English title, then first available, then slug
            _, eng_trans = StudyService.resolve_translation(study, "en")
            title = getattr(eng_trans, "title", "")
            if not title and study.translations:
                title = getattr(study.translations[0], "title", "")
            if not title:
                title = study.slug

        # Robust description fallback
        description = getattr(translation, "description", "")
        if not description:
            _, eng_trans = StudyService.resolve_translation(study, "en")
            description = getattr(eng_trans, "description", "")

        return {
            "slug": study.slug,
            "title": title,
            "description": description,
            "language": resolved_lang,
        }

    # ------------------------------------------------------------------
    # Full config resolution (participant-facing)
    # ------------------------------------------------------------------

    @staticmethod
    def _resolve_statement_data(
        study: Study,
        resolved_lang: str,
        session_token: UUID | None,
    ) -> list[dict[str, Any]]:
        """Resolve each statement's translation chain (resolved_lang → en →
        first available) and optionally apply a deterministic per-session
        shuffle when ``randomize_statement_order`` is enabled.
        """
        statements_data: list[dict[str, Any]] = []
        for s in study.statements:
            s_trans = next(
                (t for t in s.translations if t.language_code == resolved_lang), None
            )
            if not s_trans:
                s_trans = next(
                    (t for t in s.translations if t.language_code == "en"), None
                )
            if not s_trans and s.translations:
                s_trans = s.translations[0]
            text = s_trans.text if s_trans else s.code
            statements_data.append({"id": s.id, "text": text, "code": s.code})

        if study.randomize_statement_order and session_token:
            import random

            # Deterministic per-session shuffle for Q-methodology
            # reproducibility, not a security-sensitive RNG.
            local_random = random.Random(  # nosec B311
                StudyService._generate_session_seed(str(session_token))
            )
            local_random.shuffle(statements_data)
        return statements_data

    @staticmethod
    def _compute_effective_state(study: Study) -> str:
        """Compute the public-facing state of a study, accounting for
        date-based transitions (DB state stays ``active`` past the
        scheduled window). Returns the state's wire value."""
        from datetime import datetime, timezone

        if study.state != StudyState.active:
            return cast(str, study.state.value)

        now = datetime.now(timezone.utc)

        def is_now_before(target_dt: datetime) -> bool:
            if target_dt.tzinfo is None:
                return now.replace(tzinfo=None) < target_dt
            return now < target_dt

        def is_now_after(target_dt: datetime) -> bool:
            if target_dt.tzinfo is None:
                return now.replace(tzinfo=None) > target_dt
            return now > target_dt

        if study.start_date and is_now_before(study.start_date):
            return cast(str, StudyState.paused.value)
        if study.end_date and is_now_after(study.end_date):
            return cast(str, StudyState.closed.value)
        return cast(str, study.state.value)

    @staticmethod
    def _resolve_process_steps(
        translation: Any, resolved_lang: str, base_lang: str
    ) -> list[Any]:
        """Process-steps fallback chain: translation → defaults[resolved_lang]
        → defaults[base_lang] → defaults['en']."""
        return (
            (getattr(translation, "process_steps", []) or [])
            or DEFAULT_PROCESS_STEPS.get(resolved_lang)
            or DEFAULT_PROCESS_STEPS.get(base_lang)
            or DEFAULT_PROCESS_STEPS.get("en", [])
        )

    @staticmethod
    def _resolve_distribution_mode(study: Study) -> Any:
        """Return the distribution mode wire value, tolerating either a
        DistributionMode enum or a raw string (e.g. when a test fixture
        bypasses the ORM)."""
        mode = study.distribution_mode
        return mode.value if hasattr(mode, "value") else mode

    @staticmethod
    async def get_resolved_study_config(
        study: Study,
        lang: str | None = None,
        session_token: UUID | None = None,
    ) -> dict[str, Any]:
        """Resolves study configuration including translations, randomization, and state."""
        resolved_lang, translation = StudyService.resolve_translation(study, lang)

        # Transform to Frontend Format
        # Get defaults for the resolved language (try full code, then base lang, then English)
        base_lang = resolved_lang.split("-")[0]
        lang_defaults = (
            DEFAULT_TRANSLATION_CONTENT.get(resolved_lang)
            or DEFAULT_TRANSLATION_CONTENT.get(base_lang)
            or DEFAULT_TRANSLATION_CONTENT["en"]
        )

        title = getattr(translation, "title", "") or study.slug
        description = getattr(translation, "description", "") or lang_defaults.get(
            "description", ""
        )
        instructions = getattr(translation, "instructions", "") or lang_defaults.get(
            "instructions", ""
        )
        condition_of_instruction = getattr(
            translation, "condition_of_instruction", None
        ) or lang_defaults.get(
            "condition_of_instruction", "What is your stance on this statement?"
        )

        subtitle = getattr(translation, "subtitle", None) or lang_defaults.get(
            "subtitle", None
        )
        objective = getattr(translation, "objective", None) or lang_defaults.get(
            "objective", None
        )

        statements_data = StudyService._resolve_statement_data(
            study, resolved_lang, session_token
        )

        # Helper for translation attributes
        def get_t_attr(attr: str, default: Any = None) -> Any:
            return getattr(translation, attr, default) if translation else default

        effective_state = StudyService._compute_effective_state(study)

        # Bound to a local to keep the bandit suppression on a single line and
        # avoid AST propagation to the dict literal below. The field name
        # contains "password" but the value is the literal False.
        requires_password = False  # nosec B105

        return {
            "slug": study.slug,
            "title": title,
            "subtitle": subtitle,
            "description": description,
            "objective": objective,
            "instructions": instructions,
            "presort_config": study.presort_config,
            "postsort_config": study.postsort_config,
            "grid_config": study.grid_config,
            "statements": statements_data,
            "process_steps": StudyService._resolve_process_steps(
                translation, resolved_lang, base_lang
            ),
            "consent": {
                "title": get_t_attr("consent_title")
                or lang_defaults.get("consent_title"),
                "description": get_t_attr("consent_description")
                or lang_defaults.get("consent_description"),
            },
            "condition_of_instruction": condition_of_instruction,
            "pre_instruction": getattr(translation, "pre_instruction", None)
            or lang_defaults.get("pre_instruction"),
            "available_languages": [t.language_code for t in study.translations],
            "language": resolved_lang,
            "default_language": study.default_language,
            "show_statement_codes": study.show_statement_codes,
            "randomize_statement_order": study.randomize_statement_order,
            "rough_sort_enabled": study.rough_sort_enabled,
            "distribution_mode": StudyService._resolve_distribution_mode(study),
            "ui_labels": get_t_attr("ui_labels", {}) or {},
            "methodology_tips": (getattr(translation, "methodology_tips", []) or [])
            or lang_defaults.get("methodology_tips", []),
            "state": effective_state,
            "step_help": (getattr(translation, "step_help", {}) or {})
            or lang_defaults.get("step_help", {}),
            "requires_password": requires_password,
            "start_date": study.start_date,
            "end_date": study.end_date,
            "branding": study.branding
            or {"logo_url": None, "accent_color": None, "partners": []},
        }

    # ------------------------------------------------------------------
    # Activation validation
    # ------------------------------------------------------------------

    @staticmethod
    def _activation_error(key: str, **kwargs: Any) -> str:
        """Encode an activation error as the i18n-keyed JSON string the
        frontend expects. Used by every `_check_*` helper below."""
        return json.dumps({"key": f"admin.design.validation.errors.{key}", **kwargs})

    @staticmethod
    def _check_statements(study: Study) -> list[str]:
        if not study.statements:
            return [StudyService._activation_error("no_statements")]
        return []

    @staticmethod
    def _check_grid_capacity(study: Study) -> list[str]:
        """Distribution-mode-aware capacity rule:

        - ``forced`` / ``flexible``: total capacity must equal the Q-set size
          (Brown 1980; Watts & Stenner 2012). Forced enforces per-column too
          at submission; flexible relaxes per-column to a soft hint.
        - ``free``: grid must fit every statement (sum >= len). Columns may
          declare extra capacity that absorbs overflow at sort time.
        """
        if not study.grid_config:
            return [StudyService._activation_error("no_grid")]

        total_capacity = sum(int(col.get("capacity", 0)) for col in study.grid_config)
        stmt_count = len(study.statements)
        mode = getattr(study, "distribution_mode", DistributionMode.forced)
        if mode is None:
            mode = DistributionMode.forced

        if mode == DistributionMode.free:
            capacity_ok = total_capacity >= stmt_count
        else:
            capacity_ok = total_capacity == stmt_count

        if not capacity_ok:
            return [
                StudyService._activation_error(
                    "capacity_mismatch", total=total_capacity, count=stmt_count
                )
            ]
        return []

    @staticmethod
    def _check_translations(study: Study) -> list[str]:
        if not study.translations:
            return [StudyService._activation_error("no_translations")]

        errors: list[str] = []
        for t in study.translations:
            if not t.title or t.title.strip() == "":
                errors.append(
                    StudyService._activation_error(
                        "missing_title", lang=t.language_code
                    )
                )
            if not t.consent_title or t.consent_title.strip() == "":
                errors.append(
                    StudyService._activation_error(
                        "missing_consent_title", lang=t.language_code
                    )
                )
            if not t.consent_description or t.consent_description.strip() == "":
                errors.append(
                    StudyService._activation_error(
                        "missing_consent_description", lang=t.language_code
                    )
                )
            if (
                not t.condition_of_instruction
                or t.condition_of_instruction.strip() == ""
            ):
                errors.append(
                    StudyService._activation_error(
                        "missing_grid_instructions", lang=t.language_code
                    )
                )
            for i, step in enumerate(t.process_steps):
                title = step.get("title")
                if not title or title.strip() == "":
                    errors.append(
                        StudyService._activation_error(
                            "missing_step_title", index=i + 1, lang=t.language_code
                        )
                    )
        return errors

    @staticmethod
    def _check_questions(study: Study, study_langs: set[str]) -> list[str]:
        """Validate that every presort and postsort question — and every
        option of every question — has a non-empty label in every active
        study language. Legacy string labels count as English-only."""

        def fields_of(config: dict[str, Any], section: str) -> dict[str, Any]:
            key = "fields" if section == "presort" else "questions"
            return config.get(key, {})  # type: ignore[no-any-return]

        def label_in_lang(label: Any, lang: str) -> Any:
            if isinstance(label, dict):
                return label.get(lang)
            if lang == "en":
                return label
            return None

        def is_empty_label(value: Any) -> bool:
            if not value:
                return True
            return isinstance(value, str) and value.strip() == ""

        def option_label_in_lang(opt: Any, lang: str) -> Any:
            if isinstance(opt, dict):
                opt_label_obj = opt.get("label")
                if isinstance(opt_label_obj, dict):
                    return opt_label_obj.get(lang)
                if lang == "en":
                    return opt_label_obj
                return None
            if lang == "en":
                return opt
            return None

        errors: list[str] = []
        for section, config in (
            ("presort", study.presort_config),
            ("postsort", study.postsort_config),
        ):
            if not config:
                continue
            for q_id, q_config in fields_of(config, section).items():
                label = q_config.get("label")
                options = q_config.get("options", [])
                values = [
                    opt.get("value") if isinstance(opt, dict) else opt
                    for opt in options
                ]
                # repr: hand-edited JSON may hold an unhashable value
                if len(set(map(repr, values))) < len(values):
                    errors.append(
                        StudyService._activation_error(
                            "duplicate_option_value", id=q_id, section=section
                        )
                    )
                for lang in study_langs:
                    if is_empty_label(label_in_lang(label, lang)):
                        errors.append(
                            StudyService._activation_error(
                                "missing_question_label",
                                id=q_id,
                                lang=lang,
                                section=section,
                            )
                        )
                    for i, opt in enumerate(options):
                        if is_empty_label(option_label_in_lang(opt, lang)):
                            errors.append(
                                StudyService._activation_error(
                                    "missing_option_label",
                                    id=q_id,
                                    index=i + 1,
                                    lang=lang,
                                    section=section,
                                )
                            )
        return errors

    @staticmethod
    def _check_statement_translations(study: Study, study_langs: set[str]) -> list[str]:
        errors: list[str] = []
        for s in study.statements:
            s_langs = {st.language_code for st in s.translations}
            missing = study_langs - s_langs
            if missing:
                errors.append(
                    StudyService._activation_error(
                        "missing_statement_translation",
                        code=s.code,
                        missing=", ".join(missing),
                    )
                )
            for st in s.translations:
                if st.language_code in study_langs and (
                    not st.text or st.text.strip() == ""
                ):
                    errors.append(
                        StudyService._activation_error(
                            "empty_statement_text",
                            code=s.code,
                            lang=st.language_code,
                        )
                    )
        return errors

    @staticmethod
    def validate_for_activation(study: Study) -> list[str]:
        """Comprehensive check to see if a study is ready for research.

        Returns a list of i18n-encoded error messages (one JSON string per
        error). The router consumes this list as-is, so the format is part
        of the contract.
        """
        errors: list[str] = []
        errors.extend(StudyService._check_statements(study))
        errors.extend(StudyService._check_grid_capacity(study))
        errors.extend(StudyService._check_translations(study))

        # Question and statement-translation checks need the active-language
        # set; they are no-ops when no translations exist (study_langs empty).
        study_langs = {t.language_code for t in study.translations}
        errors.extend(StudyService._check_questions(study, study_langs))
        errors.extend(StudyService._check_statement_translations(study, study_langs))
        return errors
