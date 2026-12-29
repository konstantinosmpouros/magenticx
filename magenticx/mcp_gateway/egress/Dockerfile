# mcp_gateway — the one door out for MCP traffic (plan 46 §4.3).
#
# NOT an MCP server and not a gateway product: an egress proxy. It is Stripe's
# Smokescreen (https://github.com/stripe/smokescreen), an HTTP CONNECT proxy.
# The agents' MCP sessions and the bridge's MCP test / OAuth calls set it as
# their httpx `proxy=` and have no other route out; their TLS goes end to end
# through the tunnel, so the proxy never sees a request's content or a
# credential. It only decides WHERE a connection may go: it resolves the host
# and connects to the very address it checked (so DNS rebinding cannot swap the
# target), refusing loopback, RFC 1918, link-local and the metadata address,
# CGNAT (the tailnet), ULA, multicast and reserved ranges (smokescreen.yaml).
# Every refusal is a JSON log line (the monitoring stack's `mcp_gateway_denied`).
#
# Port 443 only is enforced by the clients (agents and bridge
# `core/security/mcp_egress.py` refuse any other scheme or port before
# connecting): Smokescreen's rules are by IP range and hostname, with no
# port-wide filter.
#
# Build: Smokescreen pinned to a release commit, compiled from its vendored
# modules (no network beyond the git fetch), plus a tiny healthcheck binary,
# both static; the final image is distroless, non-root, no shell. Builds on
# linux/arm64 (Dennis, natively in CI) and linux/amd64.

# Smokescreen v1.0.1 (2026-11-25, the v1 branch: security and major-bug fixes
# only). The commit is checked after the fetch, so a moved tag cannot change
# what is built. Bump both together.
ARG SMOKESCREEN_VERSION=v1.0.1
ARG SMOKESCREEN_COMMIT=b464c02dc079a541730affa3912dc1252618478f

FROM golang:1.26-alpine@sha256:ecb67f987aa1a57794c91d19ade7ae0209f2f0f5496aaef9e6ae85ddf92d02ab AS build
ARG SMOKESCREEN_VERSION
ARG SMOKESCREEN_COMMIT
RUN apk add --no-cache git
WORKDIR /src
RUN git init -q . \
    && git remote add origin https://github.com/stripe/smokescreen.git \
    && git fetch -q --depth 1 origin "$SMOKESCREEN_COMMIT" \
    && git checkout -q FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = "$SMOKESCREEN_COMMIT"
ENV CGO_ENABLED=0
RUN go build -mod=vendor -trimpath -ldflags="-s -w" -o /out/smokescreen .
COPY healthcheck/main.go /healthcheck/main.go
RUN cd /healthcheck && go build -trimpath -ldflags="-s -w" -o /out/healthcheck main.go

# The same distroless base Smokescreen's own release image uses, by digest.
FROM gcr.io/distroless/static:nonroot@sha256:e2e927ec666bae08560abb3c55d0659eceabb657f56b6782ab500a9fc7f555e3
ARG SMOKESCREEN_VERSION
# The release tag, passed in by CD (`--build-arg APP_VERSION=v1.0.0`) like the
# other images; recorded as a label only (Smokescreen has no version setting).
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="magenticx_mcp_gateway" \
      org.opencontainers.image.description="Egress proxy for MCP traffic (Stripe Smokescreen ${SMOKESCREEN_VERSION})" \
      dev.magenticx.app-version="${APP_VERSION}"
COPY --from=build --chmod=0555 /out/smokescreen /usr/local/bin/smokescreen
COPY --from=build --chmod=0555 /out/healthcheck /usr/local/bin/healthcheck
COPY --chmod=0444 smokescreen.yaml /etc/smokescreen.yaml
USER 65532:65532
EXPOSE 4750
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["/usr/local/bin/healthcheck"]
ENTRYPOINT ["/usr/local/bin/smokescreen"]
CMD ["--config-file", "/etc/smokescreen.yaml"]
