FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

WORKDIR /app

COPY ./requirements.txt .

RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && pip install --upgrade pip \
    && pip install --no-cache-dir -r requirements.txt \
    && apt-get purge -y --auto-remove build-essential \
    && rm -rf /var/lib/apt/lists/*

COPY . .

# The app's user guide, the same pages the website shows under /docs, for the
# agent to read (`harness/filesystem/layout.py`). It lives with the frontend, so
# the build names that folder: `--build-context user_guide=<agentic_ui/docs/src/content/docs>`.
COPY --from=user_guide guide ./user_guide/guide
COPY --from=user_guide mobile ./user_guide/mobile

# Pre-create every persistent mount point with UID 1000 ownership so fresh
# Docker named volumes inherit permissions the non-root container user can
# write to. Without this, Docker creates the directory as root and the
# UID-1000 process can't write into the volume.
RUN mkdir -p /var/magenticx/global/agents /var/magenticx/global/skills \
    && chown -R 1000:1000 /var/magenticx

# The release tag, passed in by CD (`--build-arg APP_VERSION=v1.21.14`). Read by
# settings.app.version, which stamps every log line. Declared last so changing
# it never invalidates the dependency layers above.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

EXPOSE 8003
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8003"]
