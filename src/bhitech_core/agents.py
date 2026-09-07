from __future__ import annotations

from typing import Any, Protocol
from uuid import UUID, uuid4

from pydantic import BaseModel, Field


class AgentContext(BaseModel):
    subject_id: str
    tenant_id: str | None = None
    trace_id: UUID = Field(default_factory=uuid4)
    metadata: dict[str, Any] = Field(default_factory=dict)


class AgentEvidence(BaseModel):
    source: str
    reference: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class AgentResult(BaseModel):
    output: dict[str, Any]
    confidence: float = Field(ge=0, le=1)
    data_gaps: list[str] = Field(default_factory=list)
    evidence: list[AgentEvidence] = Field(default_factory=list)
    advisory_only: bool = True


class AdvisoryAgent(Protocol):
    def run(self, context: AgentContext, payload: dict[str, Any]) -> AgentResult: ...
