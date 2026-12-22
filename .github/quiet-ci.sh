#!/usr/bin/env bash
# GitHub passes the generated step script as $1. Keep test output, including
# simulated pairing material, off the public log and propagate failures.
set -euo pipefail
[[ $# == 1 && -f "$1" ]]
export HOMEBRIDGE_ROOT="${RUNNER_TEMP:?}/host/node_modules/homebridge"
unset GITHUB_OUTPUT GITHUB_ENV GITHUB_PATH GITHUB_STATE GITHUB_STEP_SUMMARY
exec bash --noprofile --norc -euo pipefail "$1" >/dev/null 2>&1
