"""Verification of Firebase Authentication ID tokens.

The mobile app signs users in with Firebase Authentication and sends the
resulting ID token. DriverMemory verifies the token itself (RS256 signature
against Google's published signing certificates, audience, issuer, expiry,
auth time) so no Firebase service-account secret is needed on the server.

Reference: https://firebase.google.com/docs/auth/admin/verify-id-tokens
"""
from __future__ import annotations

import json
import re
import threading
import time
import urllib.request
from dataclasses import dataclass
from typing import Callable

import jwt
from cryptography.x509 import load_pem_x509_certificate

GOOGLE_CERTS_URL = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com"
_MAX_AGE = re.compile(r"max-age=(\d+)")
_CLOCK_SKEW_SECONDS = 60


class FirebaseAuthError(PermissionError):
    pass


@dataclass(frozen=True)
class FirebaseIdentity:
    uid: str
    email: str | None
    email_verified: bool
    sign_in_provider: str | None


CertFetcher = Callable[[], tuple[dict[str, str], int]]


def fetch_google_certs(timeout: float = 5.0) -> tuple[dict[str, str], int]:
    """Return ({kid: pem_certificate}, cache_seconds)."""
    with urllib.request.urlopen(GOOGLE_CERTS_URL, timeout=timeout) as response:  # noqa: S310 - fixed https URL
        body = json.loads(response.read().decode("utf-8"))
        match = _MAX_AGE.search(response.headers.get("Cache-Control", ""))
    return body, int(match.group(1)) if match else 3600


class FirebaseTokenVerifier:
    def __init__(
        self,
        project_id: str,
        *,
        cert_fetcher: CertFetcher = fetch_google_certs,
        clock: Callable[[], float] = time.time,
        require_verified_email: bool = False,
    ) -> None:
        if not project_id or not re.fullmatch(r"[a-z0-9-]{4,63}", project_id):
            raise ValueError("A valid Firebase project ID is required")
        self.project_id = project_id
        self.issuer = f"https://securetoken.google.com/{project_id}"
        self.require_verified_email = require_verified_email
        self._fetch = cert_fetcher
        self._clock = clock
        self._keys: dict[str, object] = {}
        self._expires_at = 0.0
        self._lock = threading.Lock()

    def _public_key(self, kid: str):
        with self._lock:
            now = self._clock()
            if kid not in self._keys or now >= self._expires_at:
                try:
                    certs, max_age = self._fetch()
                except Exception as exc:  # network/parse failure
                    if kid in self._keys:
                        return self._keys[kid]
                    raise FirebaseAuthError("Unable to load Firebase signing keys") from exc
                self._keys = {
                    key_id: load_pem_x509_certificate(pem.encode("utf-8")).public_key()
                    for key_id, pem in certs.items()
                }
                self._expires_at = now + max(60, min(max_age, 24 * 3600))
            key = self._keys.get(kid)
        if key is None:
            raise FirebaseAuthError("Firebase token signed with an unknown key")
        return key

    def verify(self, token: str) -> FirebaseIdentity:
        if not token or token.count(".") != 2 or len(token) > 8192:
            raise FirebaseAuthError("Firebase ID token required")
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise FirebaseAuthError("Malformed Firebase ID token") from exc
        if header.get("alg") != "RS256" or not isinstance(header.get("kid"), str):
            raise FirebaseAuthError("Firebase ID token must be RS256 with a key id")
        key = self._public_key(header["kid"])
        now = self._clock()
        try:
            claims = jwt.decode(
                token,
                key=key,
                algorithms=["RS256"],
                audience=self.project_id,
                issuer=self.issuer,
                leeway=_CLOCK_SKEW_SECONDS,
                options={"require": ["exp", "iat", "sub", "aud", "iss"], "verify_iat": False},
            )
        except jwt.ExpiredSignatureError as exc:
            raise FirebaseAuthError("Firebase ID token expired") from exc
        except jwt.PyJWTError as exc:
            raise FirebaseAuthError("Invalid Firebase ID token") from exc
        if claims["iat"] > now + _CLOCK_SKEW_SECONDS:
            raise FirebaseAuthError("Firebase ID token issued in the future")
        auth_time = claims.get("auth_time")
        if not isinstance(auth_time, (int, float)) or auth_time > now + _CLOCK_SKEW_SECONDS:
            raise FirebaseAuthError("Firebase ID token has an invalid auth_time")
        uid = claims["sub"]
        if not isinstance(uid, str) or not 1 <= len(uid) <= 128:
            raise FirebaseAuthError("Firebase ID token has an invalid subject")
        email_verified = bool(claims.get("email_verified", False))
        if self.require_verified_email and not email_verified:
            raise FirebaseAuthError("Verify your email address before syncing trips")
        firebase_claims = claims.get("firebase") or {}
        return FirebaseIdentity(
            uid=uid,
            email=claims.get("email"),
            email_verified=email_verified,
            sign_in_provider=firebase_claims.get("sign_in_provider") if isinstance(firebase_claims, dict) else None,
        )
