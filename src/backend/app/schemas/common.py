"""Shared validation helpers and pagination schemas."""

from typing import Annotated, Generic, TypeVar

from pydantic import AfterValidator, BaseModel

T = TypeVar("T")


def validate_non_empty_string(v: str | None) -> str | None:
    """Validator to ensure string is not empty or whitespace-only."""
    if v is None:
        return None
    if not v.strip():
        raise ValueError("String cannot be empty or whitespace only")
    return v.strip()


def check_password_bytes(value: str) -> str:
    """bcrypt reads 72 bytes and refuses more: say so before it does."""
    if len(value.encode("utf-8")) > 72:
        raise ValueError("Password must be at most 72 bytes")
    return value


NewPassword = Annotated[str, AfterValidator(check_password_bytes)]


class PaginatedResponse(BaseModel, Generic[T]):
    """Generic paginated response wrapper."""

    items: list[T]
    total: int
    limit: int
    offset: int
