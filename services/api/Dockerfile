# Osprey API plus the web app (pretend money only). Build from the repo root:
#   docker build -f services/api/Dockerfile -t osprey-api .
# compose.yaml at the repo root builds and runs it with Postgres and the engines.

# 1. The web app: Expo's static web export of apps/mobile. Without EXPO_PUBLIC_API_URL the page calls the API on its
#    own origin (/api), so the same build works on localhost:8000 and through a tunnel.
FROM node:22-slim AS web
# The dev box has 2 GB of memory plus 2 GB of swap and runs the alpha while it builds: cap Node's heap and use one
# Metro worker. Measured peak: about 0.7 GB (install and export); uncapped with two workers it was about 1.0 GB.
ENV CI=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 NODE_OPTIONS=--max-old-space-size=768
RUN npm install -g pnpm@12.23.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/mobile/package.json apps/mobile/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
COPY packages/shared packages/shared
COPY apps/mobile apps/mobile
RUN cd apps/mobile && npx expo export --platform web --output-dir /web --max-workers 1

# 2. The Python packages, installed with uv (from PyPI, pinned) into /app/.venv.
FROM python:3.13-slim AS build
RUN pip install --no-cache-dir uv==0.11.32
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/app/.venv
# osprey-strategies is a path dependency (../strategies), so keep the repo's layout under /app.
WORKDIR /app/services/api
COPY services/strategies/pyproject.toml services/strategies/README.md /app/services/strategies/
COPY services/strategies/src /app/services/strategies/src
COPY services/api/pyproject.toml services/api/uv.lock services/api/README.md ./
COPY services/api/src ./src
RUN uv sync --frozen --no-dev

# 3. The image: Python, the installed packages, the risk levels and the web app. No uv, no Node.
FROM python:3.13-slim
RUN useradd --system --uid 10001 --no-create-home osprey
COPY --from=build /app /app
COPY packages/shared/risk-levels.json packages/shared/coins.json packages/shared/real-coins.json /app/packages/shared/
COPY --from=web /web /app/web
WORKDIR /app/services/api
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 WEB_DIST=/app/web
USER osprey
EXPOSE 8000
# One worker: the scheduler thread and the per-account locks live in this one process.
CMD ["uvicorn", "osprey_api.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
