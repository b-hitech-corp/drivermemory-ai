"""Apply credentialed CORS to the whole ASGI stack, including auth/errors."""
from __future__ import annotations

import os
from collections.abc import Sequence
from typing import Any

from fastapi import FastAPI
from starlette.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp


def cors_origins() -> list[str]:
    configured = os.getenv("DRIVERMEMORY_CORS_ORIGINS")
    if configured is not None:
        # An explicit deployment allowlist remains authoritative, even if empty.
        # Browsers send origins without a trailing slash.
        origins = [value.strip().rstrip("/") for value in configured.split(",") if value.strip()]
    else:
        origins = [
            "http://localhost:3000",
            "http://localhost:5173",
            "http://127.0.0.1:3000",
            "http://127.0.0.1:5173",
            "https://app.drivermemory.com",
            "https://drivermemory.com",
            "https://www.drivermemory.com",
        ]
    if "*" in origins:
        raise ValueError("Credentialed CORS requires explicit DRIVERMEMORY_CORS_ORIGINS, not '*'")
    return list(dict.fromkeys(origins))


class CorsFastAPI(FastAPI):
    """Keep the FastAPI interface while wrapping even ServerErrorMiddleware.

    Registering CORS with add_middleware() in the core factory placed it inside
    the subsequently registered SaaS authentication middleware. Early 401/403
    responses consequently missed CORS headers. Wrapping the completed stack
    also covers unhandled 500 responses and middleware registered in the future.
    Routes, OpenAPI, app.state, lifespan, and the factory return type stay intact.
    """

    def __init__(self, *, allowed_origins: Sequence[str], **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._allowed_cors_origins = tuple(allowed_origins)
        if "*" in self._allowed_cors_origins:
            raise ValueError("Credentialed CORS requires explicit allowed origins")

    def build_middleware_stack(self) -> ASGIApp:
        return CORSMiddleware(
            app=super().build_middleware_stack(),
            allow_origins=self._allowed_cors_origins,
            allow_credentials=True,
            allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
            allow_headers=["Accept", "Authorization", "Content-Type", "X-CSRF-Token"],
        )
