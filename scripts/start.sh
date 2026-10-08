#!/bin/sh
set -e

# The Rust direct-agent service shares the SQLite database and is reached by the
# Node API through DIRECT_API_URL. It is optional so Node can run alone.
if [ -n "$DIRECT_API_URL" ] && command -v roast-direct-api >/dev/null 2>&1; then
  roast-direct-api &
fi

exec npm run start -w @slopkit/roast-api
