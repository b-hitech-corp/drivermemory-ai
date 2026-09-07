"""Reusable B-HiTech platform primitives shared by vertical AI products.

The package is intentionally domain-neutral. DriverMemory-specific telemetry,
behavior models, OEM adapters, and insurance semantics remain in ``drivermemory``.
"""

from .agents import AdvisoryAgent, AgentContext, AgentEvidence, AgentResult
from .audit import AuditEvent, AuditStore, SQLiteAuditStore
from .consent import ConsentGrant, ConsentPurpose, ConsentStore, SQLiteConsentStore
from .identity import pseudonymize_identifier
from .trust import EventValidator, TrustDecision, TrustIssue, TrustLevel, TrustPipeline

__all__ = [
    "AdvisoryAgent",
    "AgentContext",
    "AgentEvidence",
    "AgentResult",
    "AuditEvent",
    "AuditStore",
    "ConsentGrant",
    "ConsentPurpose",
    "ConsentStore",
    "EventValidator",
    "SQLiteAuditStore",
    "SQLiteConsentStore",
    "TrustDecision",
    "TrustIssue",
    "TrustLevel",
    "TrustPipeline",
    "pseudonymize_identifier",
]
