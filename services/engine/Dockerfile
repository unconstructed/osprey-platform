# Osprey engine: one placeholder strategy per container (pretend model account), or STRATEGY=stock-mix for
# engine-stocks (every stock mix, and Test it first). Build from the repo root:
#   docker build -f services/engine/Dockerfile -t osprey-engine .
#   docker run --rm -e STRATEGY=steady-mix -e API_URL=http://api:8000/api -e ENGINE_TOKEN=... osprey-engine
# compose.yaml at the repo root runs seven of them next to the API.

# 1. The Python packages, installed with uv (from PyPI, pinned) into /app/.venv.
FROM python:3.13-slim AS build
RUN pip install --no-cache-dir uv==0.11.32
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/app/.venv
# osprey-strategies is a path dependency (../strategies), so keep the repo's layout under /app.
WORKDIR /app/services/engine
COPY services/strategies/pyproject.toml services/strategies/README.md /app/services/strategies/
COPY services/strategies/src /app/services/strategies/src
COPY services/engine/pyproject.toml services/engine/uv.lock services/engine/README.md ./
COPY services/engine/src ./src
RUN uv sync --frozen --no-dev

# 2. The image: Python and the installed packages. No uv.
FROM python:3.13-slim
RUN useradd --system --uid 10001 --no-create-home osprey
COPY --from=build /app /app
WORKDIR /app/services/engine
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
USER osprey
# Nautilus's node stops cleanly on Ctrl-C.
STOPSIGNAL SIGINT
CMD ["python", "-m", "osprey_engine"]
