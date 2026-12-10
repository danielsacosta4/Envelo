#!/usr/bin/env bash
# Runs inside the Envelo container.
#
#   envelo-container.sh            full install (called by scripts/install-proxmox.sh)
#   envelo-container.sh --refresh  re-apply system setup only (called by `update`)
#
# Full install: Node.js, the envelo user, config, app code, then the system
# setup. System setup: the `update` command, the systemd service, console
# autologin and the address banner. `update` runs --refresh after fetching new
# code, so fixes to the setup reach existing containers too.
#
# Sourcing this file (as the tests do) only defines the functions.
# ENVELO_ETC and ENVELO_DATA_DIR move the config and data folders for tests.
set -Eeuo pipefail
export LC_ALL=C.UTF-8 LANG=C.UTF-8

ETC="${ENVELO_ETC:-/etc/envelo}"
# The data folder is fixed: the service may only write there.
DATA="${ENVELO_DATA_DIR:-/var/lib/envelo}"

# Settings are read as KEY=VALUE lines, never run as shell code, and only
# known keys are taken.
load_env() {
  local file="$1" line key value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"; line="${line#$'\xEF\xBB\xBF'}"   # Windows line ending, byte order mark
    [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
    value="${value#\"}"; value="${value%\"}"
    case "$key" in
      REPO|REF|PORT|GITHUB_TOKEN|AUTOLOGIN|TRUST_PROXY|PUBLIC_ORIGIN|REGISTRATION|SECURE_COOKIES|RECEIPT_QUOTA_MB) export "$key=$value" ;;
    esac
  done < "$file"
}

# merge_env FILE KEY=VALUE... [-KEY...]
# Sets the given keys in FILE and removes the -KEY ones. Every other line
# (comments, settings this script does not know) is kept as it is. The file
# is replaced in one move and readable only by root.
merge_env() {
  local file="$1"; shift
  local -A want=() drop=() written=()
  local -a order=()
  local arg line key tmp="$file.new"
  for arg in "$@"; do
    if [[ "$arg" == -* ]]; then
      drop["${arg#-}"]=1
    else
      key="${arg%%=*}"
      want["$key"]="${arg#*=}"
      order+=("$key")
    fi
  done
  ( umask 077; : > "$tmp" )
  if [[ -f "$file" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line%$'\r'}"; line="${line#$'\xEF\xBB\xBF'}"   # Windows line ending, byte order mark
      if [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)= ]]; then
        key="${BASH_REMATCH[1]}"
        [[ -n "${drop[$key]:-}" ]] && continue
        if [[ -n "${want[$key]+set}" ]]; then
          # The first line of a key gets the new value; repeats are dropped.
          [[ -n "${written[$key]:-}" ]] && continue
          printf '%s=%s\n' "$key" "${want[$key]}" >> "$tmp"
          written["$key"]=1
          continue
        fi
      fi
      printf '%s\n' "$line" >> "$tmp"
    done < "$file"
  fi
  for key in "${order[@]}"; do
    [[ -n "${written[$key]:-}" ]] || printf '%s=%s\n' "$key" "${want[$key]}" >> "$tmp"
  done
  chmod 600 "$tmp"
  mv -f "$tmp" "$file"
}

# Settings whose value in envelo.env is not valid during --refresh: they are
# reported and their lines left as they are (write_config skips them).
KEEP_AS_IS=()

# A bad value stops a new install. During `update` (--refresh) the settings
# that only the web server reads are reported and left alone instead, so one
# typo does not stop the rest of the setup.
bad_setting() {
  local mode="$1" key="$2" value="$3" rule="$4"
  if [[ "$mode" == "--refresh" ]]; then
    echo "Error: $key=$value in $ETC/envelo.env is not valid: $rule. It was left unchanged; fix it, then run update again." >&2
    KEEP_AS_IS+=("$key")
  else
    echo "$key=$value is not valid: $rule." >&2
    exit 1
  fi
}

# A comma-separated list of literal IP addresses, checked the way the server
# checks TRUST_PROXY (Node's net.isIP), so `update` never writes a value the
# server refuses to start with. Without Node (early in a fresh install) a
# strict pattern stands in.
is_ip_list() {
  local list="$1" part
  local -a parts
  [[ -n "$list" && "$list" != ,* && "$list" != *, && "$list" != *,,* ]] || return 1
  IFS=',' read -r -a parts <<<"$list"
  if command -v node >/dev/null 2>&1; then
    node -e 'const net = require("node:net"); process.exit(process.argv.slice(1).every((a) => net.isIP(a) !== 0) ? 0 : 1)' -- "${parts[@]}"
    return
  fi
  for part in "${parts[@]}"; do
    if [[ "$part" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]]; then
      (( BASH_REMATCH[1] <= 255 && BASH_REMATCH[2] <= 255 && BASH_REMATCH[3] <= 255 && BASH_REMATCH[4] <= 255 )) || return 1
    elif [[ "$part" =~ ^[0-9A-Fa-f:]+$ && "$part" == *:*:* ]]; then
      :
    else
      return 1
    fi
  done
}

# Values end up in config files and URLs: only plain ones are accepted.
#   check_settings [--refresh]
check_settings() {
  local mode="${1:-install}"
  : "${REPO:?REPO is not set}"
  : "${REF:?REF is not set}"
  : "${PORT:?PORT is not set}"
  GITHUB_TOKEN="${GITHUB_TOKEN:-}"
  # Console autologin: opt-in (anyone who may open the console gets root).
  AUTOLOGIN="${AUTOLOGIN:-0}"
  # Behind a reverse proxy (the usual setup): client addresses and HTTPS come
  # from its X-Forwarded-* headers. Set TRUST_PROXY=0 when browsers reach
  # Envelo directly, or to the proxy's addresses (comma separated). An empty
  # value set on purpose stays empty.
  TRUST_PROXY="${TRUST_PROXY-1}"
  # The address people open Envelo at, when a proxy rewrites Host.
  PUBLIC_ORIGIN="${PUBLIC_ORIGIN:-}"
  REGISTRATION="${REGISTRATION:-invite}"
  KEEP_AS_IS=()
  [[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "REPO must look like owner/name." >&2; exit 1; }
  [[ "$REF" =~ ^[A-Za-z0-9._/-]{1,100}$ && "$REF" != *..* ]] || { echo "REF must be a branch or tag name." >&2; exit 1; }
  { [[ "$PORT" =~ ^[0-9]{1,5}$ ]] && (( PORT >= 1 && PORT <= 65535 )); } || { echo "PORT must be a number from 1 to 65535." >&2; exit 1; }
  [[ "$GITHUB_TOKEN" =~ ^[A-Za-z0-9_]*$ ]] || { echo "GITHUB_TOKEN has unexpected characters." >&2; exit 1; }
  [[ "$AUTOLOGIN" =~ ^[01]$ ]] || { echo "AUTOLOGIN must be 0 or 1." >&2; exit 1; }
  local proxies="${TRUST_PROXY//[[:space:]]/}"
  if [[ -z "$proxies" || "$proxies" =~ ^[01]$ ]] || is_ip_list "$proxies"; then
    TRUST_PROXY="$proxies"
  else
    bad_setting "$mode" TRUST_PROXY "$TRUST_PROXY" "use 0, 1, or a comma-separated list of proxy IP addresses (no ranges, no 1 mixed with addresses)"
  fi
  # One trailing slash is fine (the server reads the origin out of the URL);
  # it is dropped so envelo.env holds the origin itself.
  if [[ -n "$PUBLIC_ORIGIN" && ! "$PUBLIC_ORIGIN" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?/?$ ]]; then
    bad_setting "$mode" PUBLIC_ORIGIN "$PUBLIC_ORIGIN" "use the address only, like https://budget.example.com (no path)"
  else
    PUBLIC_ORIGIN="${PUBLIC_ORIGIN%/}"
  fi
  [[ "$REGISTRATION" =~ ^(open|invite|closed)$ ]] || { echo "REGISTRATION must be open, invite or closed." >&2; exit 1; }
}

keep_as_is() {
  local k
  for k in "${KEEP_AS_IS[@]}"; do [[ "$k" == "$1" ]] && return 0; done
  return 1
}

# The service reads envelo.env; only root reads update.env (the GitHub token
# for private repositories is never handed to the web server). Only the keys
# this script manages are changed; other lines in the files are kept.
write_config() {
  mkdir -p "$ETC"
  local settings=("REPO=$REPO" "REF=$REF" "PORT=$PORT" "AUTOLOGIN=$AUTOLOGIN")
  if ! keep_as_is TRUST_PROXY; then settings+=("TRUST_PROXY=$TRUST_PROXY"); fi
  settings+=("REGISTRATION=$REGISTRATION")
  if [[ -n "${PUBLIC_ORIGIN:-}" ]] && ! keep_as_is PUBLIC_ORIGIN; then settings+=("PUBLIC_ORIGIN=$PUBLIC_ORIGIN"); fi
  if [[ -n "${SECURE_COOKIES:-}" ]]; then settings+=("SECURE_COOKIES=$SECURE_COOKIES"); fi
  if [[ -n "${RECEIPT_QUOTA_MB:-}" ]]; then settings+=("RECEIPT_QUOTA_MB=$RECEIPT_QUOTA_MB"); fi
  merge_env "$ETC/envelo.env" "${settings[@]}" -GITHUB_TOKEN
  merge_env "$ETC/update.env" "GITHUB_TOKEN=$GITHUB_TOKEN"
}

# The data folder is fixed; a DATA_DIR line left from an older setup would
# still reach the service through envelo.env, so it is taken out.
drop_data_dir() {
  local line
  line="$(grep -m1 '^DATA_DIR=' "$ETC/envelo.env" 2>/dev/null || true)"
  [[ -n "$line" ]] || return 0
  merge_env "$ETC/envelo.env" -DATA_DIR
  echo "Removed $line from $ETC/envelo.env: the data folder is always $DATA."
}

msg_info() { printf '  \033[1;33m…\033[0m %s\n' "$*"; }
msg_ok()   { printf '  \033[1;32m✔\033[0m %s\n' "$*"; }
die()      { printf '  \033[1;31m✘\033[0m %s\n' "$*" >&2; exit 1; }

# Envelo is healthy when /api/health answers 200. A version from before the
# health check (a pinned older REF) is checked with /api/version instead.
healthy() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
  [[ "$code" == "200" ]] && return 0
  [[ "$code" == "404" ]] && curl -fsS -o /dev/null --max-time 5 "http://127.0.0.1:${PORT}/api/version" 2>/dev/null
}
wait_healthy() {
  local _
  for _ in $(seq 1 30); do
    healthy && return 0
    sleep 1
  done
  return 1
}

install_update_command() {
  # Written to a temp file and moved into place, so a running `update` is
  # never overwritten mid-run.
  cat > /usr/local/bin/update.new <<'UPDATER'
#!/usr/bin/env bash
# Update Envelo to the latest code on the configured branch. Your data is kept.
# The code from before the update is kept in /opt/envelo.prev, and it, the
# service file and the sandbox drop-in are put back if the new version does
# not come up healthy.
set -Eeuo pipefail
# Folders (the ENVELO_* variables only move them for the installer's tests).
ETC="${ENVELO_ETC:-/etc/envelo}"
DATA_DIR="${ENVELO_DATA_DIR:-/var/lib/envelo}"
OPT="${ENVELO_OPT:-/opt}"
SYSTEMD_DIR="${ENVELO_SYSTEMD_DIR:-/etc/systemd/system}"
HEALTH_WAIT="${ENVELO_HEALTH_WAIT:-30}"
UNIT="$SYSTEMD_DIR/envelo.service"
DROPIN="$SYSTEMD_DIR/envelo.service.d/hardening.conf"
# Settings are read as KEY=VALUE lines, never run as shell code, and only
# known keys are taken.
load_env() {
  local file="$1" line key value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"; line="${line#$'\xEF\xBB\xBF'}"   # Windows line ending, byte order mark
    [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
    value="${value#\"}"; value="${value%\"}"
    case "$key" in
      REPO|REF|PORT|GITHUB_TOKEN|AUTOLOGIN|TRUST_PROXY|PUBLIC_ORIGIN|REGISTRATION|SECURE_COOKIES|RECEIPT_QUOTA_MB) export "$key=$value" ;;
    esac
  done < "$file"
}
load_env "$ETC/envelo.env"
load_env "$ETC/update.env"
PORT="${PORT:-3000}"
{ [[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && "$REF" =~ ^[A-Za-z0-9._/-]{1,100}$ && "$REF" != *..* ]]; } \
  || { echo "REPO or REF in $ETC/envelo.env is not valid." >&2; exit 1; }
# The data folder is fixed: the service may only write there.
# Data that a new key could not read: the database, the marker written after
# the first encrypted save, or any receipts or daily copies.
has_data() {
  [[ -e "$DATA_DIR/db.json" || -e "$DATA_DIR/.encrypted" ]] && return 0
  local dir
  for dir in backups receipts; do
    [[ -d "$DATA_DIR/$dir" && -n "$(ls -A "$DATA_DIR/$dir" 2>/dev/null)" ]] && return 0
  done
  return 1
}
if [[ ! -f "$ETC/secret.key" && ! -f "$DATA_DIR/secret.key" ]] && has_data; then
  echo "The encryption key $ETC/secret.key is missing, but there is data in $DATA_DIR." >&2
  echo "Put the key back from your backup first (envelo restore <file>, or copy secret.key from the backup)." >&2
  exit 1
fi
healthy() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
  [[ "$code" == "200" ]] && return 0
  # Versions from before /api/health.
  [[ "$code" == "404" ]] && curl -fsS -o /dev/null --max-time 5 "http://127.0.0.1:${PORT}/api/version" 2>/dev/null
}
wait_healthy() {
  local _
  for _ in $(seq 1 "$HEALTH_WAIT"); do
    healthy && return 0
    sleep 1
  done
  return 1
}
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
AUTH=()
if [[ -n "${GITHUB_TOKEN:-}" ]]; then
  # The header goes through a private file, not the command line, so the
  # token does not show in the process list.
  printf 'header = "Authorization: Bearer %s"\n' "$GITHUB_TOKEN" > "$TMP/curl.conf"
  chmod 600 "$TMP/curl.conf"
  AUTH=(--config "$TMP/curl.conf")
fi
echo "Downloading Envelo ($REF)..."
TMP_CODE="$TMP/code"
mkdir -p "$TMP_CODE"
curl -fsSL "${AUTH[@]}" "https://codeload.github.com/$REPO/tar.gz/refs/heads/$REF" \
  | tar xz -C "$TMP_CODE" --strip-components=1
OLD_VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$OPT/envelo/package.json" 2>/dev/null || true)"
# The code that is already running, byte for byte: nothing to replace, so the
# known-good copy in envelo.prev and the pre-update data copies stay as they
# are (a re-run of `update` must not push them out). The container setup it
# was installed with (scripts/install, kept with the code) counts too: a change
# to the setup alone is an update, with its safety net. An install updated by
# 0.4.1 or earlier kept no setup, so there only the code is compared, and the
# setup is put in place when the code is the same.
SAME=0
if [[ -d "$OPT/envelo" ]] \
  && diff -rq "$TMP_CODE/server" "$OPT/envelo/server" >/dev/null 2>&1 \
  && diff -rq "$TMP_CODE/src" "$OPT/envelo/src" >/dev/null 2>&1 \
  && { [[ ! -d "$OPT/envelo/scripts/install" ]] || diff -rq "$TMP_CODE/scripts/install" "$OPT/envelo/scripts/install" >/dev/null 2>&1; } \
  && cmp -s "$TMP_CODE/index.html" "$OPT/envelo/index.html" \
  && { [[ ! -f "$TMP_CODE/package.json" ]] || cmp -s "$TMP_CODE/package.json" "$OPT/envelo/package.json"; }; then
  SAME=1
  if [[ ! -d "$OPT/envelo/scripts/install" && -d "$TMP_CODE/scripts/install" ]]; then
    mkdir -p "$OPT/envelo/scripts" && cp -r "$TMP_CODE/scripts/install" "$OPT/envelo/scripts/"
  fi
  echo "Envelo${OLD_VERSION:+ $OLD_VERSION} is already up to date; the previous version and the saved copies of your data are left as they are."
fi
# Keep a copy of the data from just before this update (the last 5 are kept).
if [[ "$SAME" != "1" && -f "$DATA_DIR/db.json" ]]; then
  install -d -m 0700 -o envelo -g envelo "$DATA_DIR/backups"
  cp -p "$DATA_DIR/db.json" "$DATA_DIR/backups/pre-update-${OLD_VERSION:-unknown}-$(date +%Y%m%d-%H%M%S).json"
  chown -R envelo:envelo "$DATA_DIR/backups" 2>/dev/null || true
  ls -1t "$DATA_DIR"/backups/pre-update-*.json 2>/dev/null | tail -n +6 | xargs -r rm -f
fi
if [[ "$SAME" != "1" ]]; then
  rm -rf "$OPT/envelo.new" && mkdir -p "$OPT/envelo.new"
  cp -r "$TMP_CODE/server" "$TMP_CODE/src" "$TMP_CODE/index.html" "$OPT/envelo.new/"
  [[ -f "$TMP_CODE/package.json" ]] && cp "$TMP_CODE/package.json" "$OPT/envelo.new/"
  if [[ -d "$TMP_CODE/scripts/install" ]]; then
    mkdir -p "$OPT/envelo.new/scripts" && cp -r "$TMP_CODE/scripts/install" "$OPT/envelo.new/scripts/"
  fi
fi
# The running version, its service file and sandbox drop-in are kept, to go
# back to if the new one fails.
HAVE_PREV=0
if [[ "$SAME" != "1" && -d "$OPT/envelo" ]]; then
  rm -rf "$OPT/envelo.prev"
  cp -a "$OPT/envelo" "$OPT/envelo.prev"
  HAVE_PREV=1
fi
mkdir -p "$TMP/setup"
[[ -f "$UNIT" ]] && cp -a "$UNIT" "$TMP/setup/envelo.service"
[[ -f "$DROPIN" ]] && cp -a "$DROPIN" "$TMP/setup/hardening.conf"
if [[ "$SAME" != "1" ]]; then
  rm -rf "$OPT/envelo" && mv "$OPT/envelo.new" "$OPT/envelo"
fi
# Re-apply the container setup from the new version (autologin, banner, this
# command). A problem here must never stop the restart below.
if [[ -f "$TMP_CODE/scripts/install/envelo-container.sh" ]]; then
  bash "$TMP_CODE/scripts/install/envelo-container.sh" --refresh \
    || echo "Warning: refreshing the container setup failed; Envelo itself is still updated."
fi
VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$OPT/envelo/package.json" 2>/dev/null || true)"
# On first install the service does not exist yet; the installer starts it.
if systemctl cat envelo >/dev/null 2>&1; then
  systemctl daemon-reload
  systemctl restart envelo || true
  # Make sure the new server is the one answering, and healthy.
  if wait_healthy; then
    if [[ "$SAME" == "1" ]]; then echo "Envelo${VERSION:+ $VERSION} is running."; else echo "Envelo updated${VERSION:+ to $VERSION} and running."; fi
    exit 0
  fi
  if [[ "$HAVE_PREV" == "1" ]]; then
    echo "Envelo${VERSION:+ $VERSION} did not become healthy within $HEALTH_WAIT seconds. Rolling back..." >&2
    rm -rf "$OPT/envelo.failed"
    mv "$OPT/envelo" "$OPT/envelo.failed"
    cp -a "$OPT/envelo.prev" "$OPT/envelo"
    # The service file and drop-in as they were before the update.
    if [[ -f "$TMP/setup/envelo.service" ]]; then cp -a "$TMP/setup/envelo.service" "$UNIT"; fi
    if [[ -f "$TMP/setup/hardening.conf" ]]; then
      mkdir -p "$(dirname "$DROPIN")"
      cp -a "$TMP/setup/hardening.conf" "$DROPIN"
    else
      rm -f "$DROPIN"
    fi
    systemctl daemon-reload
    systemctl restart envelo || true
    ok=0
    if wait_healthy; then
      ok=1
    elif [[ -f "$DROPIN" ]]; then
      # As before this release: the old version may only run without the
      # extra sandboxing on this container.
      echo "Envelo${OLD_VERSION:+ $OLD_VERSION} did not come up with the extra sandboxing; trying once without the extra sandboxing." >&2
      rm -f "$DROPIN"
      systemctl daemon-reload
      systemctl restart envelo || true
      if wait_healthy; then ok=1; fi
    fi
    if [[ "$ok" == "1" ]]; then
      echo "The update was rolled back: Envelo${OLD_VERSION:+ $OLD_VERSION} is running again." >&2
    else
      echo "The update was rolled back, but Envelo${OLD_VERSION:+ $OLD_VERSION} did not come up either." >&2
    fi
    echo "The failed version is in $OPT/envelo.failed. See: journalctl -u envelo -n 50" >&2
    exit 1
  fi
  if [[ "$SAME" == "1" ]]; then
    echo "Nothing was updated (the code is unchanged) and your data is untouched, but Envelo is not answering. See: journalctl -u envelo -n 50" >&2
  else
    echo "Envelo was updated but did not start. See: journalctl -u envelo -n 50" >&2
  fi
  exit 1
fi
echo "Envelo updated${VERSION:+ to $VERSION}."
UPDATER
  chmod +x /usr/local/bin/update.new
  mv -f /usr/local/bin/update.new /usr/local/bin/update
  ln -sf /usr/local/bin/update /usr/local/bin/envelo-update
  # pct exec does not search /usr/local/bin, so also link it into /usr/bin.
  ln -sf /usr/local/bin/update /usr/bin/update
}

install_service() {
  cat > /etc/systemd/system/envelo.service <<EOF
[Unit]
Description=Envelo budgeting server
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/bin/node /opt/envelo/server/server.js
EnvironmentFile=/etc/envelo/envelo.env
Environment=HOST=0.0.0.0
Environment=DATA_DIR=/var/lib/envelo
Environment=KEY_FILE=/etc/envelo/secret.key
Restart=on-failure
User=envelo
Group=envelo
UMask=0077
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
PrivateTmp=true
ReadWritePaths=/var/lib/envelo

[Install]
WantedBy=multi-user.target
EOF
}

remove_autologin() {
  if [[ -d /etc/systemd/system/container-getty@1.service.d || -d /etc/systemd/system/console-getty.service.d ]]; then
    rm -rf /etc/systemd/system/container-getty@1.service.d /etc/systemd/system/console-getty.service.d
    systemctl daemon-reload
    systemctl restart container-getty@1.service >/dev/null 2>&1 || true
    systemctl restart console-getty.service >/dev/null 2>&1 || true
  fi
}

# Extra sandboxing in a drop-in, so it can be taken back on containers where
# a setting is not supported (the service would not start).
HARDENING=/etc/systemd/system/envelo.service.d/hardening.conf
install_hardening() {
  mkdir -p "$(dirname "$HARDENING")"
  cat > "$HARDENING" <<'CONF'
[Service]
ProtectHome=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
CONF
}

# What systemd logs when a container does not support a sandboxing setting.
# Reads the log on stdin.
is_sandbox_error() {
  grep -Eq 'status=(226/NAMESPACE|228/SECCOMP)|Failed to set up mount namespacing|Failed at step (NAMESPACE|SECCOMP)'
}

# Restart with the sandboxing. When Envelo does not come up:
#  - the log since this restart shows a sandboxing error: it runs without it;
#  - otherwise (no journald, other wording, or another failure): it is tried
#    once without the sandboxing, which stays off only if Envelo then comes
#    up. If not, the sandboxing is put back and the failure (a bug, a bad
#    setting) is left for `update` to roll back. The `update` of 0.3.x runs
#    this too and has no rollback, so a container that only runs without the
#    sandboxing must never be left down here.
check_hardening() {
  systemctl cat envelo >/dev/null 2>&1 || return 0
  systemctl daemon-reload
  local since logs
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  systemctl restart envelo || true
  wait_healthy && return 0
  [[ -f "$HARDENING" ]] || return 0
  logs="$(journalctl -u envelo --since "$since" --no-pager -q 2>/dev/null || true)"
  if is_sandbox_error <<<"$logs"; then
    echo "Envelo could not start with the extra sandboxing on this container (the log shows a sandboxing error); running without it."
    rm -f "$HARDENING"
    systemctl daemon-reload
    systemctl restart envelo || true
    return 0
  fi
  echo "Envelo did not answer after the restart, and the log shows no sandboxing error. Trying once without the extra sandboxing..."
  rm -f "$HARDENING"
  systemctl daemon-reload
  systemctl restart envelo || true
  if wait_healthy; then
    echo "Envelo runs without the extra sandboxing on this container, so it was left off."
    return 0
  fi
  install_hardening
  systemctl daemon-reload
  systemctl restart envelo || true
  echo "Envelo does not start with or without the extra sandboxing, so the sandboxing is not the cause and was put back. If this happens during an update, the update now goes back to the previous version. See: journalctl -u envelo -n 50"
}

# Start the service at boot. Safe to repeat: a half-finished first install
# that `update` completes would otherwise never start after a reboot.
enable_service() {
  systemctl enable envelo >/dev/null 2>&1 || true
}

install_console() {
  local port_suffix=""
  [[ "$PORT" == "80" ]] || port_suffix=":$PORT"

  # Log in as root on the container console without a password (opt-in with
  # AUTOLOGIN=1). The Proxmox console attaches to tty1 (container-getty@1) or
  # the console device (console-getty). Anyone allowed to open this
  # container's console in Proxmox gets root in it.
  rm -rf /etc/systemd/system/container-getty@.service.d   # broken override from 0.1.0-alpha.1
  mkdir -p /etc/systemd/system/container-getty@1.service.d /etc/systemd/system/console-getty.service.d
  cat > /etc/systemd/system/container-getty@1.service.d/override.conf <<'EOF'
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin root --noclear --keep-baud tty%I 115200,38400,9600 $TERM
EOF
  cat > /etc/systemd/system/console-getty.service.d/override.conf <<'EOF'
[Service]
ExecStart=
ExecStart=-/sbin/agetty --autologin root --noclear --keep-baud console 115200,38400,9600 $TERM
EOF
  rm -f /etc/systemd/system/console-getty.service.d/autologin.conf

  cat > /etc/profile.d/envelo-banner.sh <<EOF
# Installed by Envelo. Shows the address of this container on login.
if [ -t 1 ]; then
  ENVELO_IP="\$(hostname -I 2>/dev/null | awk '{print \$1}')"
  printf '\n  Envelo is running.\n  Internal IP:        %s\n  Open in a browser:  http://%s$port_suffix\n  Update Envelo:      update\n  Admin commands:     envelo\n\n' "\${ENVELO_IP:-unknown}" "\${ENVELO_IP:-<container-ip>}"
fi
EOF

  cat > /etc/issue <<EOF
Envelo container \n \l
Envelo: http://\4{eth0}$port_suffix

EOF

  systemctl daemon-reload
  systemctl restart container-getty@1.service >/dev/null 2>&1 || true
  systemctl restart console-getty.service >/dev/null 2>&1 || true
}

# Encryption key for the data at rest. It lives in /etc/envelo, outside the
# data folder and its backups. A key an older version created next to the
# data is moved here, so data encrypted with it stays readable. A new key is
# only made when there is no data yet: one made later could never read it.
install_key() {
  local key="$ETC/secret.key" old="$DATA/secret.key"
  mkdir -p "$ETC"
  if [[ ! -f "$key" ]]; then
    if [[ -f "$old" ]]; then
      mv "$old" "$key"
    elif has_data; then
      echo "There is encrypted data in $DATA, but its key $key is missing." >&2
      echo "A new key could not read that data, so none was made. Restore the key from your backup:" >&2
      echo "  envelo restore /root/envelo-backup-....tar.gz   (or copy secret.key from the backup to $key)" >&2
      return 1
    else
      (umask 077; head -c 32 /dev/urandom | base64 > "$key")
    fi
  fi
  set_key_owner "$key"
}
set_key_owner() {
  chown root:envelo "$1"
  chmod 640 "$1"
}
# Data that a new key could not read: the database, the marker written after
# the first encrypted save, or any receipts or daily copies.
has_data() {
  [[ -e "$DATA/db.json" || -e "$DATA/.encrypted" ]] && return 0
  local dir
  for dir in backups receipts; do
    [[ -d "$DATA/$dir" && -n "$(ls -A "$DATA/$dir" 2>/dev/null)" ]] && return 0
  done
  return 1
}

# `envelo` admin command: users, reset-password, unlock, backup, restore...
install_cli() {
  cat > /usr/local/bin/envelo <<'CLI'
#!/usr/bin/env bash
# Envelo admin commands. Run `envelo` for help.
# Settings are read as KEY=VALUE lines, never run as shell code, and only
# known keys are taken.
load_env() {
  local file="$1" line key value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"; line="${line#$'\xEF\xBB\xBF'}"   # Windows line ending, byte order mark
    [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
    value="${value#\"}"; value="${value%\"}"
    case "$key" in
      PORT) export "$key=$value" ;;
    esac
  done < "$file"
}
load_env /etc/envelo/envelo.env
# The same folders the service uses (fixed in envelo.service).
export PORT="${PORT:-3000}" DATA_DIR=/var/lib/envelo KEY_FILE=/etc/envelo/secret.key
exec /usr/bin/node /opt/envelo/server/cli.js "$@"
CLI
  chmod +x /usr/local/bin/envelo
  ln -sf /usr/local/bin/envelo /usr/bin/envelo
}

# Node.js 18 or newer is needed. Debian 12 has it; older systems get Node 20
# from NodeSource.
ensure_node() {
  local major=0
  if command -v node >/dev/null 2>&1; then
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  fi
  if (( major < 18 )); then
    export DEBIAN_FRONTEND=noninteractive
    apt-get install -y -qq ca-certificates curl gnupg >/dev/null
    mkdir -p /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
    apt-get update -qq
    apt-get install -y -qq nodejs >/dev/null
  fi
}

install_packages() {
  # sqlite3 reads Actual Budget exports on Node versions without node:sqlite.
  if ! command -v sqlite3 >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    { apt-get update -qq && apt-get install -y -qq sqlite3 >/dev/null; } \
      || echo "Could not install sqlite3; importing Actual .zip files will not work until it is installed."
  fi
}

# Sourced (by the tests): only define the functions above.
if (return 0 2>/dev/null); then
  return 0
fi

MODE="${1:-install}"
if [[ "$MODE" != "--refresh" && -f "$ETC/envelo.env" ]]; then
  # Running this again would reset hand-set settings (TRUST_PROXY, PORT...).
  die "Envelo is already installed here ($ETC/envelo.env exists). Run 'update' to get the latest version."
fi
if [[ "$MODE" == "--refresh" ]]; then
  load_env "$ETC/envelo.env"
  load_env "$ETC/update.env"
fi
check_settings "$MODE"

if [[ "$MODE" == "--refresh" ]]; then
  # Older installs kept the GitHub token in envelo.env and had no
  # TRUST_PROXY / REGISTRATION: set those keys, keep every other line.
  had_proxy="$(grep -c '^TRUST_PROXY=' "$ETC/envelo.env" 2>/dev/null || true)"
  write_config
  if [[ "${had_proxy:-0}" == "0" ]]; then
    echo "Added TRUST_PROXY=1 to $ETC/envelo.env (Envelo behind a reverse proxy). Set it to 0 if browsers reach Envelo directly."
  fi
  drop_data_dir
  install_packages
  install_update_command
  install_cli
  install_key
  install_service
  install_hardening
  enable_service
  chmod 700 "$DATA" 2>/dev/null || true
  check_hardening
  if [[ "$AUTOLOGIN" == "1" ]]; then install_console; else remove_autologin; fi
  echo "Setup refreshed."
  exit 0
fi

# Full install

msg_info "Checking network"
for _ in $(seq 1 30); do
  getent hosts deb.debian.org >/dev/null 2>&1 && break
  sleep 2
done
getent hosts deb.debian.org >/dev/null 2>&1 || die "No network inside the container."
msg_ok "Network is up"

msg_info "Installing Node.js and tools"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq nodejs curl ca-certificates tar sqlite3 >/dev/null
ensure_node
msg_ok "Node.js $(node --version) installed"

msg_info "Creating the envelo user and config"
id envelo >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin envelo
install -d -m 0700 -o envelo -g envelo "$DATA"
write_config
msg_ok "Config written to $ETC/envelo.env"

msg_info "Installing the update command"
install_update_command
msg_ok "Type 'update' in the container to get the latest version"

msg_info "Downloading Envelo ($REF)"
/usr/local/bin/update >/dev/null
msg_ok "Envelo code installed in /opt/envelo"

msg_info "Setting up encryption and the admin command"
install_cli
install_key
msg_ok "Data is encrypted with $ETC/secret.key; 'envelo' runs admin commands"

msg_info "Starting the Envelo service"
install_service
install_hardening
systemctl daemon-reload
enable_service
check_hardening
for _ in $(seq 1 15); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null && break
  sleep 1
done
curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null || die "Envelo did not start. See: journalctl -u envelo"
msg_ok "Envelo is responding on port $PORT"

if [[ "$AUTOLOGIN" == "1" ]]; then
  msg_info "Enabling console autologin and the address banner"
  install_console
  msg_ok "Console logs in automatically and shows the address"
fi
