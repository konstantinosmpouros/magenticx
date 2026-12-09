#!/bin/sh
# Run every setup step once, in name order, and exit.
#
# Steps are /opt/setup/steps/NN_name.sh, each idempotent and self-contained
# (it reads its own settings and secrets through lib.sh). The first failing step
# stops the job with its exit code, so Swarm retries the whole job (restart
# policy on-failure) and the steps after it never run on a half-done state.
set -eu

for step in /opt/setup/steps/*.sh; do
    name=$(basename "$step" .sh)
    echo "setup: $name — start"
    "$step"
    echo "setup: $name — done"
done
echo "setup: all steps done"
