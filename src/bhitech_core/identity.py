from __future__ import annotations

import hashlib


def pseudonymize_identifier(identifier: str, *, salt: str, namespace: str) -> str:
    """Return a deterministic pseudonym without retaining the raw identifier."""
    normalized = identifier.strip()
    if not normalized:
        raise ValueError("identifier must not be empty")
    if not salt:
        raise ValueError("salt must not be empty")
    if not namespace:
        raise ValueError("namespace must not be empty")
    material = f"{namespace}:{salt}:{normalized}".encode("utf-8")
    return hashlib.sha256(material).hexdigest()
