#!/usr/bin/env bash
# Move to another RustDesk release:  scripts/update.sh 1.5.6
set -euo pipefail
cd "$(dirname "$0")/.."
TAG=${1:?usage: scripts/update.sh <tag>}
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
git -c advice.detachedHead=false clone -q --depth 1 --branch "$TAG" --recurse-submodules --shallow-submodules https://github.com/rustdesk/rustdesk "$T/src"
python3 - "$TAG" "$(git -C "$T/src" rev-parse HEAD)" <<'P'
import json, sys
u = json.load(open("upstream.json")); u["rustdesk"].update(tag=sys.argv[1], commit=sys.argv[2])
open("upstream.json", "w").write(json.dumps(u, indent=2) + "\n")
P
python3 scripts/gen_workflow.py --src "$T/src"
python3 scripts/apply.py --src "$T/src" --allow-missing-key
echo "Ready: Altair now builds on RustDesk $TAG"
