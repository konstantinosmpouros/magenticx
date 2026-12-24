#!/usr/bin/env bash
# Bring back what a reboot of Dennis left down.
#
# After a boot Docker starts containers before Swarm's overlay networks are
# ready. On 2026-12-24 an automatic reboot left the proxy (nginx_npm) without its
# network, so every site was down, and langfuse-web stopped with "network not
# found". Neither recovers by itself: Swarm sees the proxy as running, and
# Docker does not retry a plain-compose container that failed to start.
#
# Runs once per boot (dennis-boot-check.service). It waits for Docker, looks, and
# restarts only what does not answer; a healthy machine is left untouched.
#
#   dennis-boot-check.sh --check    look and report, change nothing
set -uo pipefail

PROXY_SERVICE=nginx_npm
# Two sites of different stacks: one of them being down is not the proxy's fault.
PROXY_SITES=(portainer.magenticx.com agents.magenticx.com)
COMPOSE_PROJECTS=(langfuse sandbox)
DOCKER_WAIT=180
# Swarm services need a while to come up; judging them earlier restarts healthy ones.
SETTLE=${SETTLE:-90}
ROUNDS=3

check_only=false
[ "${1:-}" = "--check" ] && check_only=true

log() { echo "boot-check: $*"; }

wait_for_docker() {
  local deadline=$((SECONDS + DOCKER_WAIT))
  until [ "$(docker info -f '{{.Swarm.LocalNodeState}}' 2>/dev/null)" = active ]; do
    ((SECONDS < deadline)) || return 1
    sleep 5
  done
}

# Healthy when at least one site gets through. 000 = nothing listens;
# 502 / 504 = the proxy runs but cannot reach the services behind it.
proxy_ok() {
  local site code
  for site in "${PROXY_SITES[@]}"; do
    code=$(curl -sk -o /dev/null -m 8 -w '%{http_code}' --resolve "$site:443:127.0.0.1" "https://$site/")
    case $code in 000 | 502 | 504) ;; *) return 0 ;; esac
  done
  return 1
}

# The names of a compose project's containers that are not running, or are unhealthy.
broken_containers() {
  docker ps -a --filter "label=com.docker.compose.project=$1" --format '{{.Names}} {{.State}} {{.Status}}' |
    awk '$2 != "running" || /\(unhealthy\)/ {print $1}'
}

# Re-creates instead of restarting: the sandbox's inner Docker keeps its stale
# state through a plain restart.
recreate() {
  local name=$1 file project service
  file=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$name")
  project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$name")
  service=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$name")
  (cd "$(dirname "$file")" &&
    docker compose -p "$project" -f "$file" up -d --no-deps --force-recreate --pull never "$service")
}

# One look at everything. Returns 1 when something was (or, with --check, is) broken.
round() {
  local result=0 project name
  if proxy_ok; then
    log "proxy: ok"
  else
    result=1
    log "proxy: no site answers"
    $check_only || docker service update --quiet --force --detach "$PROXY_SERVICE" >/dev/null || log "proxy: restart failed"
  fi
  for project in "${COMPOSE_PROJECTS[@]}"; do
    local broken
    broken=$(broken_containers "$project")
    if [ -z "$broken" ]; then
      log "$project: ok"
      continue
    fi
    result=1
    for name in $broken; do
      log "$project: $name is down"
      $check_only || recreate "$name" >/dev/null || log "$project: could not bring back $name"
    done
  done
  return $result
}

wait_for_docker || { log "Docker or Swarm not ready after ${DOCKER_WAIT}s"; exit 1; }

if $check_only; then
  round
  exit
fi

sleep "$SETTLE"
for ((i = 1; i <= ROUNDS; i++)); do
  if round; then
    log "all up (round $i)"
    exit 0
  fi
  sleep 60
done
check_only=true
round && { log "all up after the last repair"; exit 0; }
log "still broken after $ROUNDS rounds"
exit 1
