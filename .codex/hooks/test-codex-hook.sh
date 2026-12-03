#!/bin/sh
# Targeted routing tests for the Codex hook adapter. Run with
# `sh .codex/hooks/test-codex-hook.sh`. They build a throwaway Git checkout so
# config changes never touch the real frontend/.impeccable/config.json.
set -eu

case $0 in
  */*|*\\*) script_dir=${0%[/\\]*} ;;
  *) script_dir=. ;;
esac
repo=$(CDPATH= cd -- "$script_dir/../.." && pwd)
hook="$repo/.agents/skills/impeccable/scripts/codex-hook"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/impeccable-hook-test.XXXXXX")
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT HUP INT TERM

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "ok: $*"; }

reset_fixture() {
  rm -rf "$tmp/frontend" "$tmp/.impeccable" "$tmp/__hook-root.css" "$tmp/frontend-config.css"
  mkdir -p "$tmp/frontend/src/components" "$tmp/frontend/.impeccable" "$tmp/.impeccable" "$tmp/.codex"
  ln -sfn "$repo/.agents" "$tmp/.agents"
  cp "$repo/.codex/hooks.json" "$tmp/.codex/hooks.json"
  cp "$repo/frontend/DESIGN.md" "$tmp/frontend/DESIGN.md"
  cat > "$tmp/.impeccable/config.json" <<'JSON'
{
  "detector": { "ignoreRules": [], "ignoreFiles": [], "ignoreValues": [] },
  "hook": { "enabled": true }
}
JSON
  cat > "$tmp/frontend/.impeccable/config.json" <<'JSON'
{
  "buildPath": "code",
  "detector": { "ignoreRules": [], "ignoreFiles": [], "ignoreValues": [] },
  "hook": { "enabled": true, "limits": { "maxFindings": 5, "maxChars": 8000 } }
}
JSON
  cat > "$tmp/frontend/src/components/__hook-test.css" <<'CSS'
.hook-test {
  border: 2px solid #58b2ff;
  border-radius: 12px;
  background: linear-gradient(90deg, #58b2ff, #b3262f);
  -webkit-background-clip: text;
  color: transparent;
  font-family: Inter, sans-serif;
}
CSS
  cat > "$tmp/__hook-root.css" <<'CSS'
.root-hook-test {
  border: 2px solid #58b2ff;
  border-radius: 12px;
  background: linear-gradient(90deg, #58b2ff, #b3262f);
  -webkit-background-clip: text;
  font-family: Inter, sans-serif;
}
CSS
  cp "$tmp/__hook-root.css" "$tmp/frontend-config.css"
}

set_frontend_config() {
  # $1 = full JSON body
  printf '%s\n' "$1" > "$tmp/frontend/.impeccable/config.json"
}

post_payload() {
  # $1 = cwd, $2 = session, $3 = file path
  printf '{"hook_event_name":"PostToolUse","session_id":"%s","cwd":"%s","tool_name":"Edit","tool_input":{"file_path":"%s"},"tool_response":{}}' \
    "$2" "$1" "$3"
}

post_payload_spaced() {
  # Same event as valid JSON with conventional spaces after colons.
  printf '{\n  "hook_event_name": "PostToolUse",\n  "session_id": "%s",\n  "cwd": "%s",\n  "tool_name": "Edit",\n  "tool_input": {\n    "file_path": "%s"\n  },\n  "tool_response": {}\n}\n' \
    "$2" "$1" "$3"
}

stop_payload() {
  # $1 = cwd, $2 = session
  printf '{"hook_event_name":"Stop","session_id":"%s","cwd":"%s","stop_hook_active":false}' "$2" "$1"
}

apply_patch_multi_payload() {
  # $1 = cwd, $2 = session, $3 = patch text with JSON-escaped newlines
  printf '{"hook_event_name":"PostToolUse","session_id":"%s","cwd":"%s","tool_name":"apply_patch","tool_input":{"command":"%s"},"tool_response":{}}' \
    "$2" "$1" "$3"
}

run_hook() {
  # run_hook <cwd> <payload-file> [environment...]
  hook_cwd=$1
  payload=$2
  shift 2
  ( cd "$hook_cwd" 2>/dev/null || exit 1
    env "$@" "$hook" < "$payload" )
}

manifest_command() {
  python3 - "$tmp/.codex/hooks.json" "$1" <<'PY'
import json
import sys

manifest, event = sys.argv[1], sys.argv[2]
try:
    data = json.load(open(manifest))
    groups = data["hooks"][event]
except (KeyError, OSError, TypeError, ValueError) as error:
    raise SystemExit(f"manifest lookup failed: {error}")

commands = [
    handler["command"]
    for group in groups
    for handler in group.get("hooks", [])
    if handler.get("type") == "command" and handler.get("command")
]
if len(commands) != 1:
    raise SystemExit(f"{event} must have exactly one command, found {len(commands)}")
print(commands[0])
PY
}

run_manifest() {
  # run_manifest <cwd> <event> <payload-file> [environment...]
  manifest_cwd=$1
  manifest_event=$2
  payload=$3
  shift 3
  command=$(manifest_command "$manifest_event") || fail "manifest command for $manifest_event"
  ( cd "$manifest_cwd" 2>/dev/null || exit 1
    env "$@" sh -c "$command" < "$payload" )
}

assert_manifest_single() {
  python3 - "$repo/.codex/hooks.json" <<'PY'
import json
import sys

data = json.load(open(sys.argv[1]))
for event in ("PostToolUse", "Stop"):
    groups = data["hooks"][event]
    assert len(groups) == 1, f"{event} has {len(groups)} matcher groups"
    handlers = [handler for group in groups for handler in group.get("hooks", [])]
    assert len(handlers) == 1, f"{event} has {len(handlers)} handlers"
    handler = handlers[0]
    assert "codex-hook" in handler.get("command", ""), f"{event} does not use the routing adapter"
    assert "impeccable.cmd" not in handler.get("commandWindows", ""), f"{event} still has the legacy Windows command"
PY
}

assert_contains() {
  # assert_contains <haystack-file> <needle> <label>
  grep -Fq -- "$2" "$1" || fail "$3: missing '$2' in $(cat "$1")"
}
assert_not_contains() {
  grep -Fq -- "$2" "$1" && fail "$3: unexpected '$2' in $(cat "$1")"
  return 0
}
assert_count() {
  # assert_count <file> <needle> <expected> <label>
  actual=$(grep -oF -- "$2" "$1" | wc -l | tr -d ' ')
  [ "$actual" -eq "$3" ] || fail "$4: expected $3 '$2', got $actual in $(cat "$1")"
}
assert_empty() {
  [ ! -s "$1" ] || fail "$2: expected no output, got $(cat "$1")"
}

mkdir -p "$tmp/.impeccable"
git init -q "$tmp"
reset_fixture

# 1. A root session editing frontend/ uses the frontend project context.
post_payload "$tmp" root-to-frontend frontend/src/components/__hook-test.css > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '"hookEventName":"PostToolUse"' "root cwd, frontend edit"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "root cwd, frontend edit"
assert_contains "$tmp/out" '[gradient-text]' "root cwd, frontend edit"
pass "root cwd routes frontend edits through frontend context"

# 2. A frontend session uses the same context with session-relative paths.
post_payload "$tmp/frontend" frontend-session src/components/__hook-test.css > "$tmp/payload"
run_hook "$tmp/frontend" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "frontend cwd"
assert_contains "$tmp/out" '[gradient-text]' "frontend cwd"
pass "frontend cwd finds the launcher and keeps relative paths meaning"

# 3. hook.enabled=false in frontend config silences frontend edits from root.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":[],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":false}}'
post_payload "$tmp" frontend-off frontend/src/components/__hook-test.css > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_empty "$tmp/out" "frontend hook off"
stop_payload "$tmp" frontend-off > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_empty "$tmp/out" "frontend hook off Stop"
pass "frontend hook off is respected for a root session and Stop"

# 4. Frontend detector ignores and limits apply to root-session edits.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true,"limits":{"maxFindings":1,"maxChars":8000}}}'
post_payload "$tmp" frontend-ignore frontend/src/components/__hook-test.css > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_not_contains "$tmp/out" '[gradient-text]' "frontend ignore"
assert_contains "$tmp/out" '[design-system-font]' "frontend ignore"
assert_contains "$tmp/out" '(1 issue(s))' "frontend limit"
pass "frontend ignores and maxFindings apply to root-session edits"

# 5. A root UI file is not mistaken for a frontend file.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
for file in __hook-root.css frontend-config.css; do
  post_payload "$tmp" root-file "$file" > "$tmp/payload"
  run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
  assert_contains "$tmp/out" '[gradient-text]' "root file $file"
  assert_contains "$tmp/out" "$file" "root file $file"
done
pass "root files keep root config even when frontend ignores a rule"

# 6. Stop uses frontend ignores for the frontend session it recorded.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text","design-system-font","overused-font"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
post_payload "$tmp" stop-ignore frontend/src/components/__hook-test.css > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
stop_payload "$tmp" stop-ignore > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_not_contains "$tmp/out" 'src/components/__hook-test.css' "frontend Stop ignore"
pass "Stop does not resurface a frontend file whose rules are ignored"

# 7. Stop still scans a frontend file that is not ignored.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":[],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
post_payload "$tmp" stop-report frontend/src/components/__hook-test.css > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
stop_payload "$tmp" stop-report > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "frontend Stop report"
assert_contains "$tmp/out" '[overused-font]' "frontend Stop report"
pass "Stop scans frontend files with frontend context"

# 8. A root Stop and a frontend Stop keep separate session caches and merge.
post_payload "$tmp" stop-both __hook-root.css > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
post_payload "$tmp" stop-both frontend/src/components/__hook-test.css > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
stop_payload "$tmp" stop-both > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "Stop merge root"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "Stop merge frontend"
pass "root Stop merges root and frontend session results"

# 9. The real manifest has one registration per event and runs from root.
assert_manifest_single
post_payload "$tmp" manifest-root frontend/src/components/__hook-test.css > "$tmp/payload"
run_manifest "$tmp" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "manifest root"
pass "real manifest has no duplicate registrations and runs from root"

# 10. The real manifest command also runs from frontend.
post_payload "$tmp/frontend" manifest-frontend src/components/__hook-test.css > "$tmp/payload"
run_manifest "$tmp/frontend" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "manifest frontend"
pass "real manifest command runs from frontend"

# 10b. The real manifest accepts valid JSON with spaces after colons.
post_payload_spaced "$tmp" manifest-spaced frontend/src/components/__hook-test.css > "$tmp/payload"
run_manifest "$tmp" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "manifest spaced json"
assert_contains "$tmp/out" '[gradient-text]' "manifest spaced json"
pass "real manifest accepts spaced JSON from a root session"

# 10c. Real Codex apply_patch payloads use tool_input.command, not .patch.
python3 - "$tmp" > "$tmp/payload" <<'PY'
import json
import sys

root = sys.argv[1]
patch = (
    "*** Begin Patch\n"
    "*** Update File: frontend/src/components/__hook-test.css\n"
    "@@\n"
    "-.hook-test {\n"
    "+.hook-test {\n"
    "*** End Patch\n"
)
payload = {
    "hook_event_name": "PostToolUse",
    "session_id": "manifest-patch",
    "cwd": root,
    "tool_name": "apply_patch",
    "tool_input": {"command": patch},
    "tool_response": {},
}
json.dump(payload, sys.stdout, separators=(",", ":"))
PY
run_manifest "$tmp" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "manifest apply_patch command"
assert_contains "$tmp/out" '[gradient-text]' "manifest apply_patch command"
pass "real manifest handles the Codex apply_patch command shape"

# 11. The real manifest respects frontend hook off and ignores.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":[],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":false}}'
post_payload "$tmp" manifest-off frontend/src/components/__hook-test.css > "$tmp/payload"
run_manifest "$tmp" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_empty "$tmp/out" "manifest frontend off"
stop_payload "$tmp" manifest-off > "$tmp/payload"
run_manifest "$tmp" Stop "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_empty "$tmp/out" "manifest frontend off Stop"

set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true,"limits":{"maxFindings":1,"maxChars":8000}}}'
post_payload "$tmp" manifest-ignore frontend/src/components/__hook-test.css > "$tmp/payload"
run_manifest "$tmp" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_not_contains "$tmp/out" '[gradient-text]' "manifest frontend ignore"
assert_contains "$tmp/out" '[design-system-font]' "manifest frontend ignore"
assert_contains "$tmp/out" '(1 issue(s))' "manifest frontend limit"
pass "real manifest respects frontend hook off, ignores and limits"

# 12. Cold startup through the real manifest never reaches a download.
fake="$tmp/fake-impeccable"
cat > "$fake" <<'FAKE'
#!/bin/sh
[ "$1" = hook ] || exit 0
[ "${IMPECCABLE_NO_DOWNLOAD:-}" = 1 ] || { echo "missing no-download guard" >&2; exit 9; }
printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"cold-ok"}}'
FAKE
chmod +x "$fake"
cold_home="$tmp/cold-home"
mkdir -p "$cold_home"
post_payload "$tmp" manifest-cold frontend/src/App.tsx > "$tmp/payload"
start=$(date +%s)
run_manifest "$tmp" PostToolUse "$tmp/payload" IMPECCABLE_BIN="$fake" IMPECCABLE_HOME="$cold_home" > "$tmp/out" 2> "$tmp/err"
end=$(date +%s)
[ $((end - start)) -lt 5 ] || fail "manifest cold startup took $((end - start))s"
assert_contains "$tmp/out" 'cold-ok' "manifest cold"
[ ! -d "$cold_home/bin" ] || fail "manifest cold startup created an engine cache"
pass "real manifest cold startup stays inside the hook budget"

# 13. The real launcher also refuses a cold install through the manifest.
cold_home="$tmp/real-cold-home"
mkdir -p "$cold_home"
post_payload "$tmp" manifest-real-cold frontend/src/App.tsx > "$tmp/payload"
start=$(date +%s)
run_manifest "$tmp" PostToolUse "$tmp/payload" HOME="$cold_home" IMPECCABLE_HOME="$cold_home/.impeccable" PATH="/usr/bin:/bin" > "$tmp/out" 2> "$tmp/err"
end=$(date +%s)
[ $((end - start)) -lt 5 ] || fail "real cold startup took $((end - start))s"
assert_empty "$tmp/out" "real cold output"
assert_contains "$tmp/err" 'engine-probe' "real cold notice"
[ ! -d "$cold_home/.impeccable/bin" ] || fail "real cold startup created an engine cache"
pass "real launcher cold startup stays inside the hook budget"

# 14. A session started below frontend/ keeps its session-relative paths.
# Codex runs hooks with the session cwd, and a session may start anywhere in
# the tree. The engine resolves frontend/.impeccable from any directory inside
# frontend, so the adapter must not rewrite the cwd while leaving paths alone.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":[],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
post_payload "$tmp/frontend/src" nested-session components/__hook-test.css > "$tmp/payload"
run_hook "$tmp/frontend/src" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "nested session edit"
assert_contains "$tmp/out" '[gradient-text]' "nested session edit"
stop_payload "$tmp/frontend/src" nested-session > "$tmp/payload"
run_hook "$tmp/frontend/src" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '[overused-font]' "nested session Stop"
pass "a session started below frontend/ keeps finding frontend files"

# 15. The Windows manifest must survive Codex's outer `cmd /C "<line>"` wrap.
# Codex wraps the hook line in one pair of quotes; any embedded quote is
# mangled (openai/codex#38168), so the command must contain none.
[ -f "$repo/.agents/skills/impeccable/scripts/codex-hook.ps1" ] || fail "missing codex-hook.ps1"
[ -f "$repo/.agents/skills/impeccable/scripts/codex-hook.cmd" ] || fail "missing codex-hook.cmd"
win_cmd=$(python3 -c 'import json,sys; h=json.load(open(sys.argv[1]))["hooks"]; print(h["PostToolUse"][0]["hooks"][0].get("commandWindows",""))' "$repo/.codex/hooks.json")
case $win_cmd in
  *'"'*) fail "commandWindows contains embedded quotes that Codex's cmd /C wrap mangles" ;;
esac
case $win_cmd in
  *-EncodedCommand*) : ;;
  *) fail "commandWindows must use a quote-free launcher resolution" ;;
esac
! grep -Fq '< $' "$repo/.agents/skills/impeccable/scripts/codex-hook.ps1" || \
  fail "codex-hook.ps1 uses unsupported PowerShell '<' input redirection"
posix_cmd=$(python3 -c 'import json,sys; h=json.load(open(sys.argv[1]))["hooks"]; print(h["PostToolUse"][0]["hooks"][0].get("command",""))' "$repo/.codex/hooks.json")
case $posix_cmd in
  *"git rev-parse --show-toplevel"*) : ;;
  *) fail "POSIX command does not resolve the launcher from the Git root" ;;
esac
pass "hook manifests are quote-safe and resolve from the Git root"

# 16. A mixed apply_patch from a root session sends each file to its project.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
mixed_root='*** Begin Patch\n*** Update File: __hook-root.css\n@@\n }\n*** Update File: frontend/src/components/__hook-test.css\n@@\n }\n*** End Patch'
apply_patch_multi_payload "$tmp" mixed-root "$mixed_root" > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "mixed root edit"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "mixed frontend edit"
assert_count "$tmp/out" '__hook-root.css' 1 "mixed root edit"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "mixed frontend edit"
assert_count "$tmp/out" '[gradient-text]' 1 "mixed root config"
assert_count "$tmp/out" '[design-system-font]' 1 "mixed frontend config"
stop_payload "$tmp" mixed-root > "$tmp/payload"
run_hook "$tmp" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "mixed root Stop"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "mixed frontend Stop"
assert_count "$tmp/out" '__hook-root.css' 1 "mixed root Stop"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "mixed frontend Stop"
pass "mixed root apply_patch routes both projects once and Stop sees both"

# 17. A frontend-started session can edit a root file with ../.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
mixed_frontend='*** Begin Patch\n*** Update File: ../__hook-root.css\n@@\n }\n*** Update File: src/components/__hook-test.css\n@@\n }\n*** End Patch'
apply_patch_multi_payload "$tmp/frontend" mixed-frontend "$mixed_frontend" > "$tmp/payload"
run_hook "$tmp/frontend" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "frontend mixed root edit"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "frontend mixed edit"
assert_count "$tmp/out" '__hook-root.css' 1 "frontend mixed root edit"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "frontend mixed edit"
assert_count "$tmp/out" '[gradient-text]' 1 "frontend mixed root config"
assert_count "$tmp/out" '[design-system-font]' 1 "frontend mixed config"
stop_payload "$tmp/frontend" mixed-frontend > "$tmp/payload"
run_hook "$tmp/frontend" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "frontend mixed root Stop"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "frontend mixed Stop"
assert_count "$tmp/out" '__hook-root.css' 1 "frontend mixed root Stop"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "frontend mixed Stop"
pass "a frontend session routes ../ root edits and its own files once"

# 18. The same split works below frontend/ with ../../.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
mixed_nested='*** Begin Patch\n*** Update File: ../../__hook-root.css\n@@\n }\n*** Update File: components/__hook-test.css\n@@\n }\n*** End Patch'
apply_patch_multi_payload "$tmp/frontend/src" mixed-nested "$mixed_nested" > "$tmp/payload"
run_hook "$tmp/frontend/src" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "nested mixed root edit"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "nested mixed edit"
assert_count "$tmp/out" '__hook-root.css' 1 "nested mixed root edit"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "nested mixed edit"
stop_payload "$tmp/frontend/src" mixed-nested > "$tmp/payload"
run_hook "$tmp/frontend/src" "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "nested mixed root Stop"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "nested mixed Stop"
assert_count "$tmp/out" '__hook-root.css' 1 "nested mixed root Stop"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "nested mixed Stop"
pass "a nested frontend session routes ../../ root edits and its own files once"

# 19. The real manifest gets the same mixed routing from root and frontend.
set_frontend_config '{"buildPath":"code","detector":{"ignoreRules":["gradient-text"],"ignoreFiles":[],"ignoreValues":[]},"hook":{"enabled":true}}'
apply_patch_multi_payload "$tmp" manifest-mixed-root "$mixed_root" > "$tmp/payload"
run_manifest "$tmp" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "manifest mixed root"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "manifest mixed frontend"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "manifest mixed frontend"
apply_patch_multi_payload "$tmp/frontend" manifest-mixed-frontend "$mixed_frontend" > "$tmp/payload"
run_manifest "$tmp/frontend" PostToolUse "$tmp/payload" > "$tmp/out" 2> "$tmp/err"
assert_contains "$tmp/out" '__hook-root.css' "manifest mixed root from frontend"
assert_contains "$tmp/out" 'src/components/__hook-test.css' "manifest mixed frontend from frontend"
assert_count "$tmp/out" 'src/components/__hook-test.css' 1 "manifest mixed frontend from frontend"
pass "the real manifest routes mixed apply_patch from root and frontend"

echo "All Codex hook tests passed."
