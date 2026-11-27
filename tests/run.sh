#!/bin/sh
# Runs the logic + sync tests with macOS's built-in JavaScriptCore shell, then the Alexa
# skill tests with Node (skipped if Node isn't installed).
cd "$(dirname "$0")/.."
JSC=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
"$JSC" js/dates.js js/model.js js/sync.js tests/logic.test.js || exit 1
if command -v node >/dev/null 2>&1; then node tests/alexa.test.js; else echo "alexa: skipped (no node)"; fi
