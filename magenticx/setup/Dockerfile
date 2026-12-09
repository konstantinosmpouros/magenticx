# setup — the stack's one-shot job: runs every step in steps/ once, then exits.
#
# For work that must happen before (or beside) the long-running services but is
# not part of any one of them: today the per-service Postgres roles
# (steps/10_db_roles.sh). Every step is idempotent — the job re-runs whenever its
# spec changes (a new tag, a rotated secret name) and must converge to the same
# state. A new step is a new numbered file in steps/; see run.sh.
#
# Plain Alpine + the Postgres 16 client only (psql, pg_isready): the full
# postgres image carries a server, gosu and their CVEs that nothing here uses.
# Add tools only when a step needs them. Builds on linux/arm64 (Dennis) and
# linux/amd64.
FROM alpine:3.22

# `apk upgrade` takes the base image's fixed packages (busybox, …) at build time.
RUN apk upgrade --no-cache && apk add --no-cache postgresql16-client && adduser -D -H -u 10001 setup

# The release tag, passed in by CD like the other images; a label only.
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="magenticx_setup" \
      org.opencontainers.image.description="One-shot setup job: idempotent steps run once per deploy" \
      dev.magenticx.app-version="${APP_VERSION}"

# Folders first: COPY --chmod into a missing folder gives the folder that mode
# too (0444, not traversable).
RUN install -d -m 0755 /opt/setup /opt/setup/steps /opt/setup/sql
COPY --chmod=0555 run.sh lib.sh /opt/setup/
COPY --chmod=0555 steps/ /opt/setup/steps/
COPY --chmod=0444 sql/ /opt/setup/sql/

# Unprivileged; no step needs local privilege.
USER 10001
HEALTHCHECK NONE
ENTRYPOINT ["/opt/setup/run.sh"]
