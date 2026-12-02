FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml ./
RUN mkdir -p app && touch app/__init__.py \
    && pip install hatchling \
    && pip install --no-build-isolation . \
    && pip uninstall -y sistem-antrian \
    && rm -rf app

COPY app ./app
COPY migrations ./migrations
COPY alembic.ini ./

RUN pip install --no-deps --no-build-isolation . \
    && useradd --create-home --uid 10001 appuser \
    && mkdir -p /data/media \
    && chown -R 10001:10001 /data/media

USER appuser

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://localhost:8000/api/health || exit 1

CMD ["sh", "-c", "alembic upgrade head && python -m app.bootstrap && exec uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2"]
