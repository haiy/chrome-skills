#!/bin/sh
set -eu

XVFB_DISPLAY="${DISPLAY:-:99}"
XVFB_SCREEN="${XVFB_SCREEN:-1920x1080x24}"

if ! pgrep -f "Xvfb ${XVFB_DISPLAY}" >/dev/null 2>&1; then
  Xvfb "${XVFB_DISPLAY}" -screen 0 "${XVFB_SCREEN}" -ac +extension RANDR >/tmp/xvfb.log 2>&1 &
fi

exec node xueqiu-service.js

