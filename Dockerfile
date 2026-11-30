# syntax=docker/dockerfile:1
#
# Slurm Web Navigator container image.
#
#   docker build -t slurm-web-navigator .
#   docker run --rm -p 8080:8080 slurm-web-navigator     # demo mode
#
# Stages:
#   frontend  builds the static UI once on the build host (output is arch independent)
#   backend   installs the Python package and its dependencies into /opt/venv
#   runtime   slim Python image with only the venv and the static files
#
# Base image tags are literal so Dependabot can bump them.

# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:26-slim AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------------------------------------------------------------------------
FROM python:3.12-slim AS backend
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_INPUT=1
RUN python -m venv /opt/venv
COPY backend/ /src/backend/
RUN --mount=type=cache,target=/root/.cache/pip \
    /opt/venv/bin/pip install /src/backend
# pip is not needed at runtime.
RUN /opt/venv/bin/python -m pip uninstall -y pip

# ---------------------------------------------------------------------------
FROM python:3.12-slim AS runtime

ARG VERSION=dev
ARG REVISION=unknown
ARG CREATED=unknown
LABEL org.opencontainers.image.title="slurm-web-navigator" \
      org.opencontainers.image.description="Read-only web dashboard for Slurm clusters" \
      org.opencontainers.image.source="https://github.com/miguelgila/slurm-web-navigator" \
      org.opencontainers.image.url="https://github.com/miguelgila/slurm-web-navigator" \
      org.opencontainers.image.licenses="BSD-3-Clause" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"

# Fixed numeric IDs so Kubernetes runAsNonRoot can verify the user.
RUN groupadd --system --gid 10001 swn \
 && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin swn

COPY --from=backend /opt/venv /opt/venv
COPY --from=frontend /src/frontend/dist /app/static

ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    SWN_STATIC_DIR=/app/static \
    SWN_VERSION=${VERSION}

WORKDIR /app
USER 10001:10001
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import os, sys, urllib.request; port = os.environ.get('SWN_PORT', '8080'); sys.exit(0 if urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=2).status == 200 else 1)"]

ENTRYPOINT ["swn"]
