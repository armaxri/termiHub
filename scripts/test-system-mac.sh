#!/usr/bin/env bash
# Old name for scripts/test-system.sh, which covers Linux and macOS.
# Forwards every argument; see that script (or --help) for the options.
exec "$(dirname "${BASH_SOURCE[0]}")/test-system.sh" "$@"
