#!/usr/bin/env bash
# Run the unit tests of all seven Python packages in one venv (needs uv).
# Live tests are skipped unless IMPORTLY_LIVE_TEST=1 and IMPORTLY_API_KEY are set
# (about $0.06 per full live run).
set -euo pipefail
cd "$(dirname "$0")/.."

[ -d .venv ] || uv venv -q ${PYTHON_VERSION:+--python "$PYTHON_VERSION"} .venv
# The other packages depend on importly from PyPI; install the local copy first so tests use it.
uv pip install -q --python .venv/bin/python -e "./importly[test]"
uv pip install -q --python .venv/bin/python -e "./langchain-importly[test]" -e "./llama-index-readers-importly[test]" -e "./pydantic-ai-importly[test]" \
  -e "./youtube-transcript-api-importly[test]" -e "./tiktokapi-importly[test]" -e "./yt-dlp-importly[test]"
status=0
for pkg in importly langchain-importly llama-index-readers-importly pydantic-ai-importly youtube-transcript-api-importly tiktokapi-importly yt-dlp-importly; do
  echo "== $pkg"
  (cd "$pkg" && ../.venv/bin/python -m pytest -q) || status=1
done
exit $status
