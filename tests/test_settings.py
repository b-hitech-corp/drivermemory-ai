from drivermemory.settings import database_url


def test_explicit_database_url_wins(monkeypatch):
    monkeypatch.setenv("DRIVERMEMORY_DATABASE_URL", "postgresql://a:b@h/db")
    monkeypatch.setenv("DRIVERMEMORY_DB_HOST", "ignored")
    assert database_url() == "postgresql://a:b@h/db"


def test_url_assembled_from_rds_secret_fields(monkeypatch):
    monkeypatch.delenv("DRIVERMEMORY_DATABASE_URL", raising=False)
    monkeypatch.setenv("DRIVERMEMORY_DB_HOST", "db.example.rds.amazonaws.com")
    monkeypatch.setenv("DRIVERMEMORY_DB_USER", "drivermemory")
    monkeypatch.setenv("DRIVERMEMORY_DB_PASSWORD", "p@ss:w/rd?#")
    monkeypatch.setenv("DRIVERMEMORY_DB_PORT", "5432")
    assert database_url() == (
        "postgresql://drivermemory:p%40ss%3Aw%2Frd%3F%23@db.example.rds.amazonaws.com:5432/drivermemory?sslmode=require"
    )


def test_sqlite_when_nothing_configured(monkeypatch):
    monkeypatch.delenv("DRIVERMEMORY_DATABASE_URL", raising=False)
    monkeypatch.delenv("DRIVERMEMORY_DB_HOST", raising=False)
    assert database_url() == ""
