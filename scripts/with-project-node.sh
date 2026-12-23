#!/bin/sh
# Runs a command on the Node version in .node-version, whatever the calling shell has:
#   sh scripts/with-project-node.sh pnpm test
# The git hooks go through it (lefthook.yml), so a commit or a push is checked on the
# Node that the image runs. It needs fnm only when the shell is on another version.
set -eu

wanted="$(cat "$(dirname "$0")/../.node-version")"
current="$(node --version 2>/dev/null || echo none)"

case "$current" in
  "v$wanted" | "v$wanted".*) exec "$@" ;;
esac

if ! command -v fnm >/dev/null 2>&1; then
  echo "Arca needs Node $wanted and this shell has $current. Switch to it and try again." >&2
  exit 1
fi
if ! fnm exec --using="$wanted" -- node --version >/dev/null 2>&1; then
  echo "Arca needs Node $wanted and this shell has $current. Install it: fnm install $wanted" >&2
  exit 1
fi
exec fnm exec --using="$wanted" -- "$@"
