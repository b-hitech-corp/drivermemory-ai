from __future__ import annotations

from enum import StrEnum
from typing import Any, Protocol

from pydantic import BaseModel, Field


class TrustLevel(StrEnum):
    RAW = "raw"
    QUARANTINED = "quarantined"
    APPROVED = "approved"


class TrustIssue(BaseModel):
    code: str = Field(min_length=1)
    message: str = Field(min_length=1)


class TrustDecision(BaseModel):
    level: TrustLevel
    issues: list[TrustIssue] = Field(default_factory=list)

    @property
    def approved(self) -> bool:
        return self.level == TrustLevel.APPROVED


class EventValidator(Protocol):
    def validate(self, event: Any) -> list[TrustIssue]: ...


class TrustPipeline:
    """Reusable raw/quarantine/approved trust gate inspired by MineLogX."""

    def __init__(self, validators: list[EventValidator] | None = None) -> None:
        self.validators = validators or []

    def evaluate(self, event: Any) -> TrustDecision:
        issues: list[TrustIssue] = []
        for validator in self.validators:
            issues.extend(validator.validate(event))
        return TrustDecision(
            level=TrustLevel.APPROVED if not issues else TrustLevel.QUARANTINED,
            issues=issues,
        )
