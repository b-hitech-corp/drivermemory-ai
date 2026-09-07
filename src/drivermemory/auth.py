from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from pydantic import BaseModel, EmailStr, Field, field_validator

from .tenancy import TenantPrincipal

UserRole = Literal["owner", "admin", "developer", "analyst", "viewer"]

ROLE_SCOPES: dict[UserRole, list[str]] = {
    "owner": ["*"],
    "admin": [
        "tenant:read", "tenant:admin", "members:read", "members:write",
        "telemetry:write", "profile:read", "consent:read", "consent:write", "audit:read",
    ],
    "developer": ["tenant:read", "telemetry:write", "profile:read", "audit:read"],
    "analyst": ["tenant:read", "profile:read", "consent:read", "audit:read"],
    "viewer": ["tenant:read", "profile:read", "consent:read"],
}


class User(BaseModel):
    user_id: UUID = Field(default_factory=uuid4)
    email: EmailStr
    name: str = Field(min_length=2, max_length=120)
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    disabled_at: datetime | None = None

    @field_validator("created_at", "disabled_at")
    @classmethod
    def normalize_time(cls, value: datetime | None) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class Membership(BaseModel):
    tenant_id: UUID
    user_id: UUID
    role: UserRole
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class SessionPrincipal(TenantPrincipal):
    user_id: UUID
    email: EmailStr
    name: str
    role: UserRole
    session_id: UUID
    csrf_token: str


class Invitation(BaseModel):
    invitation_id: UUID
    tenant_id: UUID
    email: EmailStr
    role: UserRole
    created_by: UUID
    created_at: datetime
    expires_at: datetime
    accepted_at: datetime | None = None
    revoked_at: datetime | None = None


class IssuedInvitation(Invitation):
    token: str


class AuthenticationError(PermissionError):
    pass


class AuthStore:
    def __init__(self, path: str | Path, *, session_pepper: str) -> None:
        if not session_pepper:
            raise ValueError("session_pepper is required")
        self.path = Path(path)
        self.session_pepper = session_pepper.encode("utf-8")
        self.passwords = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)
        if str(self.path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        return conn

    def _initialize(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    user_id TEXT PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    disabled_at TEXT
                );
                CREATE TABLE IF NOT EXISTS tenant_memberships (
                    tenant_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (tenant_id, user_id),
                    FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_memberships_user ON tenant_memberships(user_id, created_at);
                CREATE TABLE IF NOT EXISTS user_sessions (
                    session_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    tenant_id TEXT NOT NULL,
                    token_digest TEXT NOT NULL UNIQUE,
                    csrf_token TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    last_used_at TEXT,
                    revoked_at TEXT,
                    FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE,
                    FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id, expires_at);
                CREATE TABLE IF NOT EXISTS tenant_invitations (
                    invitation_id TEXT PRIMARY KEY,
                    tenant_id TEXT NOT NULL,
                    email TEXT NOT NULL COLLATE NOCASE,
                    role TEXT NOT NULL,
                    token_digest TEXT NOT NULL UNIQUE,
                    created_by TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    accepted_at TEXT,
                    revoked_at TEXT,
                    FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE,
                    FOREIGN KEY (created_by) REFERENCES users(user_id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_invitations_tenant ON tenant_invitations(tenant_id, created_at DESC);
                """
            )

    def create_user(self, *, email: str, name: str, password: str) -> User:
        if len(password) < 10:
            raise ValueError("Password must be at least 10 characters")
        user = User(email=email.strip().lower(), name=name.strip())
        payload = user.model_dump(mode="json")
        try:
            with self._connect() as conn:
                conn.execute(
                    "INSERT INTO users (user_id,email,name,password_hash,created_at,disabled_at) VALUES (?,?,?,?,?,NULL)",
                    (payload["user_id"], payload["email"], payload["name"], self.passwords.hash(password), payload["created_at"]),
                )
        except sqlite3.IntegrityError as exc:
            raise ValueError("An account with this email already exists") from exc
        return user

    def get_user_by_email(self, email: str) -> User | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ? COLLATE NOCASE", (email.strip().lower(),)).fetchone()
        return _user(row) if row else None

    def get_user(self, user_id: UUID | str) -> User | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE user_id = ?", (str(user_id),)).fetchone()
        return _user(row) if row else None

    def verify_password(self, email: str, password: str) -> User:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE email = ? COLLATE NOCASE", (email.strip().lower(),)).fetchone()
        if row is None or row["disabled_at"] is not None:
            raise AuthenticationError("Invalid email or password")
        try:
            if not self.passwords.verify(row["password_hash"], password):
                raise AuthenticationError("Invalid email or password")
        except (VerifyMismatchError, InvalidHashError):
            raise AuthenticationError("Invalid email or password")
        return _user(row)

    def add_membership(self, tenant_id: UUID | str, user_id: UUID | str, role: UserRole) -> Membership:
        membership = Membership(tenant_id=tenant_id, user_id=user_id, role=role)
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO tenant_memberships (tenant_id,user_id,role,created_at) VALUES (?,?,?,?) ON CONFLICT(tenant_id,user_id) DO UPDATE SET role=excluded.role",
                (str(membership.tenant_id), str(membership.user_id), role, membership.created_at.isoformat()),
            )
        return membership

    def get_membership(self, tenant_id: UUID | str, user_id: UUID | str) -> Membership | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM tenant_memberships WHERE tenant_id=? AND user_id=?", (str(tenant_id), str(user_id))).fetchone()
        return _membership(row) if row else None

    def list_memberships_for_user(self, user_id: UUID | str) -> list[Membership]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM tenant_memberships WHERE user_id=? ORDER BY created_at", (str(user_id),)).fetchall()
        return [_membership(row) for row in rows]

    def list_members(self, tenant_id: UUID | str) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT m.*,u.email,u.name,u.disabled_at FROM tenant_memberships m JOIN users u ON u.user_id=m.user_id WHERE m.tenant_id=? ORDER BY m.created_at,u.email",
                (str(tenant_id),),
            ).fetchall()
        return [
            {"user_id": row["user_id"], "email": row["email"], "name": row["name"], "role": row["role"], "created_at": row["created_at"], "disabled_at": row["disabled_at"]}
            for row in rows
        ]

    def create_session(self, *, user_id: UUID | str, tenant_id: UUID | str, ttl_hours: int = 168) -> tuple[str, SessionPrincipal]:
        membership = self.get_membership(tenant_id, user_id)
        user = self.get_user(user_id)
        if membership is None or user is None or user.disabled_at is not None:
            raise AuthenticationError("User does not have access to this tenant")
        session_id = uuid4()
        token = f"dm_session_{secrets.token_urlsafe(40)}"
        csrf = secrets.token_urlsafe(24)
        now = datetime.now(timezone.utc)
        expires = now + timedelta(hours=ttl_hours)
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO user_sessions (session_id,user_id,tenant_id,token_digest,csrf_token,created_at,expires_at,last_used_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,NULL)",
                (str(session_id), str(user.user_id), str(tenant_id), self._digest(token), csrf, now.isoformat(), expires.isoformat(), now.isoformat()),
            )
        return token, SessionPrincipal(
            tenant_id=tenant_id, tenant_slug="default", scopes=ROLE_SCOPES[membership.role],
            user_id=user.user_id, email=user.email, name=user.name, role=membership.role,
            session_id=session_id, csrf_token=csrf,
        )

    def authenticate_session(self, token: str, tenant_lookup) -> SessionPrincipal:
        digest = self._digest(token)
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """SELECT s.*,u.email,u.name,u.disabled_at,m.role
                   FROM user_sessions s JOIN users u ON u.user_id=s.user_id
                   JOIN tenant_memberships m ON m.user_id=s.user_id AND m.tenant_id=s.tenant_id
                   WHERE s.token_digest=?""",
                (digest,),
            ).fetchone()
            if row is None or row["revoked_at"] is not None or row["disabled_at"] is not None:
                raise AuthenticationError("Invalid or expired session")
            expires = datetime.fromisoformat(row["expires_at"])
            if expires.tzinfo is None:
                expires = expires.replace(tzinfo=timezone.utc)
            if expires <= now:
                raise AuthenticationError("Invalid or expired session")
            conn.execute("UPDATE user_sessions SET last_used_at=? WHERE session_id=?", (now.isoformat(), row["session_id"]))
        tenant = tenant_lookup(row["tenant_id"])
        if tenant is None or tenant.status != "active":
            raise AuthenticationError("Tenant is unavailable")
        role: UserRole = row["role"]
        return SessionPrincipal(
            tenant_id=row["tenant_id"], tenant_slug=tenant.slug, scopes=ROLE_SCOPES[role],
            user_id=row["user_id"], email=row["email"], name=row["name"], role=role,
            session_id=row["session_id"], csrf_token=row["csrf_token"],
        )

    def revoke_session(self, token: str) -> None:
        with self._connect() as conn:
            conn.execute("UPDATE user_sessions SET revoked_at=COALESCE(revoked_at,?) WHERE token_digest=?", (datetime.now(timezone.utc).isoformat(), self._digest(token)))

    def issue_invitation(self, *, tenant_id: UUID | str, email: str, role: UserRole, created_by: UUID | str, ttl_hours: int = 72) -> IssuedInvitation:
        invitation_id = uuid4()
        now = datetime.now(timezone.utc)
        expires = now + timedelta(hours=ttl_hours)
        token = f"dm_invite_{secrets.token_urlsafe(32)}"
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO tenant_invitations (invitation_id,tenant_id,email,role,token_digest,created_by,created_at,expires_at,accepted_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,NULL,NULL)",
                (str(invitation_id), str(tenant_id), email.strip().lower(), role, self._digest(token), str(created_by), now.isoformat(), expires.isoformat()),
            )
        return IssuedInvitation(invitation_id=invitation_id, tenant_id=tenant_id, email=email.strip().lower(), role=role, created_by=created_by, created_at=now, expires_at=expires, token=token)

    def list_invitations(self, tenant_id: UUID | str) -> list[Invitation]:
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM tenant_invitations WHERE tenant_id=? ORDER BY created_at DESC", (str(tenant_id),)).fetchall()
        return [_invitation(row) for row in rows]

    def accept_invitation(self, *, token: str, name: str, password: str) -> tuple[User, Membership, UUID]:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM tenant_invitations WHERE token_digest=?", (self._digest(token),)).fetchone()
        if row is None or row["accepted_at"] is not None or row["revoked_at"] is not None:
            raise AuthenticationError("Invalid invitation")
        expires = datetime.fromisoformat(row["expires_at"])
        if expires.tzinfo is None:
            expires = expires.replace(tzinfo=timezone.utc)
        if expires <= now:
            raise AuthenticationError("Invitation has expired")
        user = self.get_user_by_email(row["email"])
        if user is None:
            user = self.create_user(email=row["email"], name=name, password=password)
        membership = self.add_membership(row["tenant_id"], user.user_id, row["role"])
        with self._connect() as conn:
            conn.execute("UPDATE tenant_invitations SET accepted_at=? WHERE invitation_id=? AND accepted_at IS NULL", (now.isoformat(), row["invitation_id"]))
        return user, membership, UUID(row["tenant_id"])

    def _digest(self, token: str) -> str:
        return hmac.new(self.session_pepper, token.encode("utf-8"), hashlib.sha256).hexdigest()


def _user(row: sqlite3.Row) -> User:
    return User(user_id=row["user_id"], email=row["email"], name=row["name"], created_at=row["created_at"], disabled_at=row["disabled_at"])


def _membership(row: sqlite3.Row) -> Membership:
    return Membership(tenant_id=row["tenant_id"], user_id=row["user_id"], role=row["role"], created_at=row["created_at"])


def _invitation(row: sqlite3.Row) -> Invitation:
    return Invitation(invitation_id=row["invitation_id"], tenant_id=row["tenant_id"], email=row["email"], role=row["role"], created_by=row["created_by"], created_at=row["created_at"], expires_at=row["expires_at"], accepted_at=row["accepted_at"], revoked_at=row["revoked_at"])


class PostgresAuthStore:
    def __init__(self, database_url: str, *, session_pepper: str) -> None:
        if not session_pepper:
            raise ValueError("session_pepper is required")
        self.database_url = database_url
        self.session_pepper = session_pepper.encode("utf-8")
        self.passwords = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)

    def _connect(self):
        try:
            import psycopg
            from psycopg.rows import dict_row
        except ImportError as exc:
            raise RuntimeError("PostgreSQL auth requires psycopg") from exc
        return psycopg.connect(self.database_url, row_factory=dict_row)

    def create_user(self, *, email: str, name: str, password: str) -> User:
        if len(password) < 10:
            raise ValueError("Password must be at least 10 characters")
        user = User(email=email.strip().lower(), name=name.strip())
        try:
            with self._connect() as conn, conn.cursor() as cur:
                cur.execute(
                    "INSERT INTO users (user_id,email,name,password_hash,created_at,disabled_at) VALUES (%s,%s,%s,%s,%s,NULL)",
                    (user.user_id, user.email, user.name, self.passwords.hash(password), user.created_at),
                )
        except Exception as exc:
            if exc.__class__.__name__ == "UniqueViolation":
                raise ValueError("An account with this email already exists") from exc
            raise
        return user

    def get_user_by_email(self, email: str) -> User | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE lower(email)=lower(%s)", (email.strip(),)); row=cur.fetchone()
        return _pg_user(row) if row else None

    def get_user(self, user_id: UUID | str) -> User | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE user_id=%s", (str(user_id),)); row=cur.fetchone()
        return _pg_user(row) if row else None

    def verify_password(self, email: str, password: str) -> User:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM users WHERE lower(email)=lower(%s)", (email.strip(),)); row=cur.fetchone()
        if row is None or row["disabled_at"] is not None:
            raise AuthenticationError("Invalid email or password")
        try:
            self.passwords.verify(row["password_hash"], password)
        except (VerifyMismatchError, InvalidHashError):
            raise AuthenticationError("Invalid email or password")
        return _pg_user(row)

    def add_membership(self, tenant_id: UUID | str, user_id: UUID | str, role: UserRole) -> Membership:
        membership=Membership(tenant_id=tenant_id,user_id=user_id,role=role)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO tenant_memberships (tenant_id,user_id,role,created_at) VALUES (%s,%s,%s,%s) ON CONFLICT (tenant_id,user_id) DO UPDATE SET role=excluded.role", (membership.tenant_id,membership.user_id,role,membership.created_at))
        return membership

    def get_membership(self, tenant_id: UUID | str, user_id: UUID | str) -> Membership | None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenant_memberships WHERE tenant_id=%s AND user_id=%s",(str(tenant_id),str(user_id))); row=cur.fetchone()
        return _pg_membership(row) if row else None

    def list_memberships_for_user(self, user_id: UUID | str) -> list[Membership]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenant_memberships WHERE user_id=%s ORDER BY created_at",(str(user_id),)); rows=cur.fetchall()
        return [_pg_membership(r) for r in rows]

    def list_members(self, tenant_id: UUID | str) -> list[dict]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT m.*,u.email,u.name,u.disabled_at FROM tenant_memberships m JOIN users u ON u.user_id=m.user_id WHERE m.tenant_id=%s ORDER BY m.created_at,u.email",(str(tenant_id),)); rows=cur.fetchall()
        return [{"user_id":str(r["user_id"]),"email":r["email"],"name":r["name"],"role":r["role"],"created_at":r["created_at"],"disabled_at":r["disabled_at"]} for r in rows]

    def create_session(self, *, user_id: UUID | str, tenant_id: UUID | str, ttl_hours: int = 168) -> tuple[str, SessionPrincipal]:
        membership=self.get_membership(tenant_id,user_id); user=self.get_user(user_id)
        if membership is None or user is None or user.disabled_at is not None:
            raise AuthenticationError("User does not have access to this tenant")
        sid=uuid4(); token=f"dm_session_{secrets.token_urlsafe(40)}"; csrf=secrets.token_urlsafe(24); now=datetime.now(timezone.utc); expires=now+timedelta(hours=ttl_hours)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO user_sessions (session_id,user_id,tenant_id,token_digest,csrf_token,created_at,expires_at,last_used_at,revoked_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,NULL)",(sid,user.user_id,str(tenant_id),self._digest(token),csrf,now,expires,now))
        return token, SessionPrincipal(tenant_id=tenant_id,tenant_slug="default",scopes=ROLE_SCOPES[membership.role],user_id=user.user_id,email=user.email,name=user.name,role=membership.role,session_id=sid,csrf_token=csrf)

    def authenticate_session(self, token: str, tenant_lookup) -> SessionPrincipal:
        now=datetime.now(timezone.utc)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT s.*,u.email,u.name,u.disabled_at,m.role FROM user_sessions s JOIN users u ON u.user_id=s.user_id JOIN tenant_memberships m ON m.user_id=s.user_id AND m.tenant_id=s.tenant_id WHERE s.token_digest=%s",(self._digest(token),)); row=cur.fetchone()
            if row is None or row["revoked_at"] is not None or row["disabled_at"] is not None or row["expires_at"] <= now:
                raise AuthenticationError("Invalid or expired session")
            cur.execute("UPDATE user_sessions SET last_used_at=%s WHERE session_id=%s",(now,row["session_id"]))
        tenant=tenant_lookup(row["tenant_id"])
        if tenant is None or tenant.status != "active": raise AuthenticationError("Tenant is unavailable")
        role: UserRole=row["role"]
        return SessionPrincipal(tenant_id=row["tenant_id"],tenant_slug=tenant.slug,scopes=ROLE_SCOPES[role],user_id=row["user_id"],email=row["email"],name=row["name"],role=role,session_id=row["session_id"],csrf_token=row["csrf_token"])

    def revoke_session(self, token: str) -> None:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("UPDATE user_sessions SET revoked_at=COALESCE(revoked_at,%s) WHERE token_digest=%s",(datetime.now(timezone.utc),self._digest(token)))

    def issue_invitation(self, *, tenant_id: UUID | str, email: str, role: UserRole, created_by: UUID | str, ttl_hours: int = 72) -> IssuedInvitation:
        iid=uuid4(); now=datetime.now(timezone.utc); expires=now+timedelta(hours=ttl_hours); token=f"dm_invite_{secrets.token_urlsafe(32)}"
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("INSERT INTO tenant_invitations (invitation_id,tenant_id,email,role,token_digest,created_by,created_at,expires_at,accepted_at,revoked_at) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,NULL,NULL)",(iid,str(tenant_id),email.strip().lower(),role,self._digest(token),str(created_by),now,expires))
        return IssuedInvitation(invitation_id=iid,tenant_id=tenant_id,email=email.strip().lower(),role=role,created_by=created_by,created_at=now,expires_at=expires,token=token)

    def list_invitations(self, tenant_id: UUID | str) -> list[Invitation]:
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenant_invitations WHERE tenant_id=%s ORDER BY created_at DESC",(str(tenant_id),)); rows=cur.fetchall()
        return [_pg_invitation(r) for r in rows]

    def accept_invitation(self, *, token: str, name: str, password: str) -> tuple[User, Membership, UUID]:
        now=datetime.now(timezone.utc)
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT * FROM tenant_invitations WHERE token_digest=%s",(self._digest(token),)); row=cur.fetchone()
        if row is None or row["accepted_at"] is not None or row["revoked_at"] is not None: raise AuthenticationError("Invalid invitation")
        if row["expires_at"] <= now: raise AuthenticationError("Invitation has expired")
        user=self.get_user_by_email(row["email"])
        if user is None: user=self.create_user(email=row["email"],name=name,password=password)
        membership=self.add_membership(row["tenant_id"],user.user_id,row["role"])
        with self._connect() as conn, conn.cursor() as cur:
            cur.execute("UPDATE tenant_invitations SET accepted_at=%s WHERE invitation_id=%s AND accepted_at IS NULL",(now,row["invitation_id"]))
        return user,membership,UUID(str(row["tenant_id"]))

    def _digest(self, token: str) -> str:
        return hmac.new(self.session_pepper,token.encode("utf-8"),hashlib.sha256).hexdigest()


def _pg_user(row) -> User:
    return User(user_id=row["user_id"],email=row["email"],name=row["name"],created_at=row["created_at"],disabled_at=row["disabled_at"])


def _pg_membership(row) -> Membership:
    return Membership(tenant_id=row["tenant_id"],user_id=row["user_id"],role=row["role"],created_at=row["created_at"])


def _pg_invitation(row) -> Invitation:
    return Invitation(invitation_id=row["invitation_id"],tenant_id=row["tenant_id"],email=row["email"],role=row["role"],created_by=row["created_by"],created_at=row["created_at"],expires_at=row["expires_at"],accepted_at=row["accepted_at"],revoked_at=row["revoked_at"])
