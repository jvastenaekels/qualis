"""Admin routes for study import, export, and statistics."""

import json
import logging
import re
import secrets
from datetime import datetime, timezone
from typing import Any, cast

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, field_validator
from pydantic import ValidationError as PydanticValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.dependencies import (
    check_study_permission,
    get_current_user,
    get_current_project,
    require_project_role,
)
from app.limiter import limiter
from app.models import (
    AudioRecording,
    Participant,
    RecruitmentLink,
    Statement,
    StatementTranslation,
    Study,
    StudyRole,
    StudyState,
    StudyTranslation,
    User,
    Project,
    ProjectMember,
    ProjectRole,
)
from app.schemas import StudyStatsRead
from app.schemas.recruitment import RecruitmentLinkCreate
from app.schemas.studies import StudyCreate
from app.schemas.responses import StorageUsageResponse

router = APIRouter()
logger = logging.getLogger(__name__)


# ------------------------------------------------------------------
# Stats
# ------------------------------------------------------------------


@router.get("/{slug}/stats", response_model=StudyStatsRead)
async def get_study_stats(
    study: Study = Depends(check_study_permission(StudyRole.viewer)),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Get aggregated study statistics."""
    from app.services.study_data_service import StudyDataService

    # Service returns the StudyStats TypedDict; FastAPI serialises via response_model.
    return cast(dict[str, Any], await StudyDataService.get_study_stats(db, study.id))


# ------------------------------------------------------------------
# Export
# ------------------------------------------------------------------


@router.get("/{slug}/export/config")
async def export_study_config(
    study: Study = Depends(check_study_permission(StudyRole.viewer)),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    """
    Export study configuration without participant data.
    Returns clean JSON suitable for import.
    """
    # Ensure relationships are loaded
    stmt = (
        select(Study)
        .where(Study.id == study.id)
        .options(
            selectinload(Study.translations),
            selectinload(Study.statements).selectinload(Statement.translations),
            selectinload(Study.recruitment_links),
        )
    )
    res = await db.execute(stmt)
    study = res.scalar_one()

    # Build export structure
    config = {
        "version": "1.0",  # Schema version for future compatibility
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "exported_by": current_user.email,
        "study": {
            "slug": study.slug,
            "default_language": study.default_language,
            "show_statement_codes": study.show_statement_codes,
            "randomize_statement_order": study.randomize_statement_order,
            "symmetry_lock": study.symmetry_lock,
            "rough_sort_enabled": study.rough_sort_enabled,
            "distribution_mode": study.distribution_mode.value,
            "data_retention_months": study.data_retention_months,
            "grid_config": study.grid_config,
            "presort_config": study.presort_config,
            "postsort_config": study.postsort_config,
            "branding": study.branding,
            # Viewers can export: say that a password exists, never its hash.
            "requires_password": study.requires_password,
            "start_date": study.start_date.isoformat().replace("+00:00", "Z")
            if study.start_date
            else None,
            "end_date": study.end_date.isoformat().replace("+00:00", "Z")
            if study.end_date
            else None,
            "translations": [
                {
                    "language_code": t.language_code,
                    "title": t.title,
                    "subtitle": t.subtitle,
                    "description": t.description,
                    "objective": t.objective,
                    "instructions": t.instructions,
                    "condition_of_instruction": t.condition_of_instruction,
                    "pre_instruction": t.pre_instruction,
                    "consent_title": t.consent_title,
                    "consent_description": t.consent_description,
                    "ui_labels": t.ui_labels,
                    "process_steps": t.process_steps,
                    "methodology_tips": t.methodology_tips,
                    "step_help": t.step_help,
                }
                for t in study.translations
            ],
            "statements": [
                {
                    "code": s.code,
                    "translations": [
                        {"language_code": st.language_code, "text": st.text}
                        for st in s.translations
                    ],
                }
                for s in sorted(study.statements, key=lambda s: s.display_order)
            ],
            "recruitment_links": [
                {
                    "type": link.type.value,
                    "name": link.name,
                    "capacity": link.capacity,
                    "is_active": link.is_active,
                    # We do not export tokens as they are secrets/unique
                    # We do not export usage stats
                }
                for link in study.recruitment_links
            ],
        },
    }

    filename = (
        f"{study.slug}_config_{datetime.now(timezone.utc).strftime('%Y%m%d')}.json"
    )

    return JSONResponse(
        content=config,
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


# ------------------------------------------------------------------
# Import validation
# ------------------------------------------------------------------


class ValidationSummary(BaseModel):
    title: str
    languages: list[str]
    statement_count: int
    grid_range: str
    has_presort: bool
    has_postsort: bool


class ValidationResult(BaseModel):
    valid: bool
    errors: list[str]
    warnings: list[str]
    summary: ValidationSummary | None = None


# ---------------------------------------------------------------------------
# Import-validation helpers
#
# Each `_check_*` returns (errors, warnings) lists of i18n-encoded JSON
# strings. `_run_import_checks` aggregates them.
# ---------------------------------------------------------------------------


def _format_import_error(key: str, **kwargs: Any) -> str:
    return json.dumps({"key": f"admin.import.validation.errors.{key}", **kwargs})


def _format_import_warning(key: str, **kwargs: Any) -> str:
    return json.dumps({"key": f"admin.import.validation.warnings.{key}", **kwargs})


def _check_import_version(config: dict[str, Any]) -> list[str]:
    version = config.get("version")
    if not version:
        return [_format_import_error("missing_version")]
    if version != "1.0":
        return [_format_import_error("unsupported_version", version=version)]
    return []


def _check_required_fields(study_data: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    for field in ("translations", "statements", "grid_config"):
        if field not in study_data:
            errors.append(_format_import_error("missing_field", field=field))
    return errors


def _check_import_translations(
    translations: list[dict[str, Any]],
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []

    if not translations:
        errors.append(_format_import_error("no_translations"))
        return errors, warnings

    consent_missing = False
    for i, trans in enumerate(translations):
        for field in ("language_code", "title"):
            if field not in trans or not trans[field]:
                errors.append(
                    _format_import_error(
                        "missing_translation_field", index=i + 1, field=field
                    )
                )

        if not trans.get("consent_title") or not trans.get("consent_description"):
            consent_missing = True

        lang_code = trans.get("language_code", "")
        if lang_code and not re.match(r"^[a-z]{2}(-[A-Z]{2})?$", lang_code):
            errors.append(_format_import_error("invalid_lang_code", lang=lang_code))

    if consent_missing:
        warnings.append(_format_import_warning("missing_consent_draft"))
    return errors, warnings


def _check_import_statements(
    statements: list[dict[str, Any]],
) -> list[str]:
    errors: list[str] = []
    if not statements:
        errors.append(_format_import_error("no_statements"))

    codes = [s.get("code") for s in statements if isinstance(s, dict) and s.get("code")]
    duplicates = [code for code in codes if codes.count(code) > 1]
    if duplicates:
        errors.append(
            _format_import_error(
                "duplicate_codes",
                codes=", ".join(set(str(c) for c in duplicates if c)),
            )
        )

    for i, stmt in enumerate(statements):
        if "translations" not in stmt or not stmt["translations"]:
            errors.append(
                _format_import_error("missing_stmt_translations", index=i + 1)
            )
    return errors


def _check_import_grid(
    grid_config: Any, statement_count: int
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    if not grid_config:
        return errors, warnings
    if not isinstance(grid_config, list):
        errors.append(_format_import_error("invalid_grid_config"))
        return errors, warnings

    try:
        grid_capacity = sum(
            int(col.get("capacity", 0)) for col in grid_config if isinstance(col, dict)
        )
        if statement_count != grid_capacity:
            warnings.append(
                _format_import_warning(
                    "grid_capacity_mismatch",
                    count=statement_count,
                    capacity=grid_capacity,
                )
            )
    except (KeyError, TypeError, ValueError) as e:
        errors.append(_format_import_error("invalid_grid_structure", error=str(e)))
    return errors, warnings


def _check_import_branding(branding: Any) -> list[str]:
    """Return warnings about external (http://) resources in the branding
    payload. Note: the partner-logo warning is intentionally a plain
    descriptive string for backwards compat, while the main logo is a
    keyed JSON warning.
    """
    warnings: list[str] = []
    if not isinstance(branding, dict):
        return warnings

    logo_url = branding.get("logo_url")
    if logo_url and logo_url.startswith("http"):
        warnings.append(_format_import_warning("external_logo"))

    partners = branding.get("partners") or []
    for partner in partners:
        partner_logo = partner.get("logo_url") if isinstance(partner, dict) else None
        if (
            isinstance(partner, dict)
            and partner_logo
            and partner_logo.startswith("http")
        ):
            warnings.append(
                f"Partner '{partner.get('name', 'Unknown')}' logo references external resource"
            )
    return warnings


class _ImportedLink(RecruitmentLinkCreate):
    is_active: bool = True


class _ImportedStudy(StudyCreate):
    recruitment_links: list[_ImportedLink] = []


def _parse_imported_study(
    study_data: dict[str, Any],
) -> tuple[_ImportedStudy | None, list[str]]:
    """Read the file through the schemas a study is created with.

    A study they refuse would be stored, then break every page that reads it.
    A null means the default, and unknown keys are dropped.
    """

    def without_nulls(value: Any) -> Any:
        if isinstance(value, dict):
            return {k: v for k, v in value.items() if v is not None}
        return value

    data = without_nulls(study_data)
    if isinstance(data.get("translations"), list):
        data["translations"] = [without_nulls(t) for t in data["translations"]]
    # The slug is asked for separately, and an imported study is always a draft.
    data = {"presort_config": {}, "postsort_config": {}, **data}
    data |= {"slug": "imported", "state": StudyState.draft}
    try:
        return _ImportedStudy.model_validate(data), []
    except PydanticValidationError as e:
        return None, [
            _format_import_error(
                "invalid_field",
                # Counted from 1, like the other messages.
                field=".".join(
                    str(part + 1 if isinstance(part, int) else part)
                    for part in error["loc"]
                ),
                reason=error["msg"].removeprefix("Value error, "),
            )
            for error in e.errors()
        ]


def _entries(value: Any) -> list[dict[str, Any]]:
    """The objects of a list; the schemas report anything else."""
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def _run_import_checks(
    config: dict[str, Any],
) -> tuple[list[str], list[str], _ImportedStudy | None]:
    """Run every check on an import payload: ``(errors, warnings, study)``.

    Shared by ``/validate-import`` (advisory) and ``/import`` (enforcing) so
    the two can never drift. The study is there when there are no errors.
    """
    study_raw = config.get("study")
    study_data: dict[str, Any] = study_raw if isinstance(study_raw, dict) else {}
    translations = _entries(study_data.get("translations"))
    statements = _entries(study_data.get("statements"))

    t_errors, t_warnings = _check_import_translations(translations)
    g_errors, g_warnings = _check_import_grid(
        study_data.get("grid_config"), len(statements)
    )
    errors = [
        *_check_import_version(config),
        *_check_required_fields(study_data),
        *t_errors,
        *_check_import_statements(statements),
        *g_errors,
    ]
    warnings = [
        *t_warnings,
        *g_warnings,
        *_check_import_branding(study_data.get("branding")),
    ]
    # Exports made before 0.8.3 held the hash itself.
    if study_data.get("requires_password") or study_data.get("access_password"):
        warnings.append(_format_import_warning("password_not_imported"))

    # The checks above have translated messages: the schemas only add what they miss.
    if errors:
        return errors, warnings, None
    study, errors = _parse_imported_study(study_data)
    return errors, warnings, study


@router.post("/validate-import", response_model=ValidationResult)
@limiter.limit("30/minute")
async def validate_study_import(
    request: Request,
    config: dict[str, Any],
    current_user: User = Depends(get_current_user),
    project_ctx: tuple[Project, ProjectMember] = Depends(get_current_project),
    db: AsyncSession = Depends(get_db),
) -> "ValidationResult":
    """Validate an imported study payload without creating the study."""
    errors, warnings, study = _run_import_checks(config)

    summary: ValidationSummary | None = None
    if study:
        scores = [column.score for column in study.grid_config]
        summary = ValidationSummary(
            title=study.translations[0].title,
            languages=[t.language_code for t in study.translations],
            statement_count=len(study.statements),
            grid_range=f"{min(scores)} to {max(scores)}" if scores else "Unknown",
            has_presort=bool(config["study"].get("presort_config")),
            has_postsort=bool(config["study"].get("postsort_config")),
        )

    return ValidationResult(
        valid=study is not None, errors=errors, warnings=warnings, summary=summary
    )


# ------------------------------------------------------------------
# Import
# ------------------------------------------------------------------


class StudyImportRequest(BaseModel):
    config: dict
    new_slug: str

    @field_validator("new_slug")
    @classmethod
    def validate_slug(cls, v: str) -> str:
        if not re.match(r"^[a-z0-9-]{3,100}$", v):
            raise ValueError(
                "Slug must be 3-100 characters, lowercase letters, numbers, and hyphens only"
            )
        return v


class StudyImportResponse(BaseModel):
    slug: str
    message: str


@router.post("/import", response_model=StudyImportResponse)
@limiter.limit("30/minute")
async def import_study_config(
    request: Request,
    import_data: StudyImportRequest,
    current_user: User = Depends(get_current_user),
    project_ctx: tuple[Project, ProjectMember] = Depends(
        require_project_role(ProjectRole.member)
    ),
    db: AsyncSession = Depends(get_db),
) -> "StudyImportResponse":
    """
    Import study configuration from exported JSON.
    Creates a new study in draft state.
    """
    project, member = project_ctx

    config = import_data.config
    # Check slug uniqueness
    query = select(Study).where(Study.slug == import_data.new_slug)
    result = await db.execute(query)
    if result.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Study with slug '{import_data.new_slug}' already exists",
        )

    # /import is reachable directly (/validate-import is advisory), so check again
    # before touching the database.
    validation_errors, _, study_in = _run_import_checks(config)
    if study_in is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "message": "Invalid study configuration",
                "errors": validation_errors,
            },
        )

    # Create Study in DRAFT
    try:
        db_study = Study(
            **study_in.model_dump(
                exclude={"slug", "translations", "statements", "recruitment_links"}
            ),
            slug=import_data.new_slug,
            project_id=project.id,
        )
        db_study.default_language = db_study.default_language or "en"
        db.add(db_study)
        await db.flush()

        for t_in in study_in.translations:
            db.add(StudyTranslation(study_id=db_study.id, **t_in.model_dump()))

        for idx, s_in in enumerate(study_in.statements):
            stmt = Statement(study_id=db_study.id, code=s_in.code, display_order=idx)
            db.add(stmt)
            await db.flush()
            for st_in in s_in.translations:
                db.add(StatementTranslation(statement_id=stmt.id, **st_in.model_dump()))

        for link_in in study_in.recruitment_links:
            db.add(
                RecruitmentLink(
                    study_id=db_study.id,
                    token=secrets.token_urlsafe(16),
                    **link_in.model_dump(),
                )
            )

        await db.commit()
    except (IntegrityError, ValueError) as e:
        # Structurally-plausible payload that slipped past pre-validation
        # (e.g. a malformed date string → ValueError, or a DB constraint hit →
        # IntegrityError). Surface a clean 400; never leak str(e) to the client.
        await db.rollback()
        logger.warning("Study import rejected (bad payload): %s", e, exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The study configuration could not be imported. Check the file and try again.",
        )
    except Exception:
        await db.rollback()
        logger.error("Unexpected error during study import", exc_info=True)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="An unexpected error occurred while importing the study.",
        )

    return StudyImportResponse(
        slug=db_study.slug, message="Study imported successfully"
    )


# ------------------------------------------------------------------
# Storage usage
# ------------------------------------------------------------------


@router.get("/{slug}/storage-usage", response_model=StorageUsageResponse)
async def get_study_storage_usage(
    slug: str,
    study: Study = Depends(check_study_permission(StudyRole.viewer)),
    db: AsyncSession = Depends(get_db),
) -> StorageUsageResponse:
    """
    Get audio storage usage statistics for a study.

    Returns:
        Dictionary with total_bytes, total_mb, file_count, quota_mb, quota_bytes, usage_percent
    """
    # Total storage used
    result = await db.execute(
        select(
            func.coalesce(func.sum(AudioRecording.file_size_bytes), 0).label(
                "total_bytes"
            ),
            func.count(AudioRecording.id).label("file_count"),
        )
        .join(Participant)
        .where(Participant.study_id == study.id)
    )
    stats = result.first()

    # Get quota from config
    audio_config = study.postsort_config.get("audio", {})
    quota_mb = audio_config.get("max_storage_mb", 100)

    # Handle case where no recordings exist yet
    total_bytes = stats.total_bytes if stats else 0
    file_count = stats.file_count if stats else 0

    return StorageUsageResponse(
        total_bytes=total_bytes,
        total_mb=round(total_bytes / 1024 / 1024, 2),
        file_count=file_count,
        quota_mb=quota_mb,
        quota_bytes=quota_mb * 1024 * 1024,
        usage_percent=round((total_bytes / (quota_mb * 1024 * 1024)) * 100, 2)
        if quota_mb > 0
        else 0,
    )
