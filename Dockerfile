FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DRIVERMEMORY_COOKIE_SECURE=true \
    DRIVERMEMORY_REQUIRE_INGEST_CONSENT=true \
    DRIVERMEMORY_ENABLE_DEMO=false \
    DRIVERMEMORY_CORS_ORIGINS=https://app.drivermemory.com,https://drivermemory.com,https://www.drivermemory.com

WORKDIR /app

COPY pyproject.toml README.md ./
COPY src ./src
COPY migrations ./migrations
RUN pip install --no-cache-dir '.[aws]'

RUN mkdir -p /app/data

EXPOSE 8000

# The public console requires account/session routes, which the core API lacks.
# Set DRIVERMEMORY_API_KEY_PEPPER (and SESSION_PEPPER) in the host secret store.
CMD ["sh", "-c", "python -m drivermemory.migrate && exec uvicorn drivermemory.saas_api:app --host 0.0.0.0 --port ${PORT:-8000}"]
