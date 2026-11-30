# Osprey engine: one placeholder strategy per container. Build from the repo root:
#   docker build -f services/engine/Dockerfile -t osprey-engine .
#   docker run --rm -e STRATEGY=steady-mix -e API_URL=http://api:8000/api -e ENGINE_TOKEN=... osprey-engine
FROM python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PROJECT_ENVIRONMENT=/app/.venv PYTHONUNBUFFERED=1

# osprey-strategies is a path dependency (../strategies), so keep the same layout.
WORKDIR /app/services/engine
COPY services/strategies/pyproject.toml services/strategies/README.md /app/services/strategies/
COPY services/strategies/src /app/services/strategies/src
COPY services/engine/pyproject.toml services/engine/uv.lock services/engine/README.md ./
COPY services/engine/src ./src
RUN uv sync --frozen --no-dev

RUN useradd --create-home --uid 10001 osprey
USER osprey
ENV PATH=/app/.venv/bin:$PATH
# Nautilus's node stops cleanly on Ctrl-C.
STOPSIGNAL SIGINT
CMD ["python", "-m", "osprey_engine"]
