#!/bin/sh
# Stop writes while taking the archive, then resume before transferring it.
set -eu
umask 077
exec 9>/run/lock/mapletrace.lock
flock -x 9
mountpoint -q /mnt/mapletrace-data || { echo 'Case data volume is not mounted' >&2; exit 1; }
cd /opt/mapletrace/current
compose() { docker compose --project-name mapletrace --env-file /opt/mapletrace/.env -f scripts/compose.vultr.yaml "$@"; }
container=$(compose ps -q backend)
[ -n "$container" ] || { echo 'Backend container is missing' >&2; exit 1; }
[ "$(docker inspect -f '{{.State.Running}}' "$container")" = true ] || { echo 'Backend is not running; refusing to change its state' >&2; exit 1; }
mkdir -p /opt/mapletrace/backup-tmp
archive=$(mktemp /opt/mapletrace/backup-tmp/mapletrace-XXXXXXXX.tar.gz)
restart_needed=no
restore_backend() {
    compose start backend || return 1
    restart_needed=no
    domain=$(compose exec -T frontend printenv MAPLETRACE_DOMAIN) || return 1
    [ -n "$domain" ] || return 1
    attempt=0
    until curl -fsS --max-time 5 --resolve "$domain:443:127.0.0.1" "https://$domain/health" >/dev/null &&
          curl -fsS --max-time 5 --resolve "$domain:443:127.0.0.1" "https://$domain/api/health" >/dev/null; do
        attempt=$((attempt + 1))
        if [ "$attempt" -ge 30 ]; then
            echo 'HTTPS health checks did not recover after the backup' >&2
            return 1
        fi
        sleep 2
    done
}
cleanup() {
    if [ "$restart_needed" = yes ]; then
        restore_backend || echo 'ERROR: failed to restore backend health; intervention required' >&2
    fi
    rm -f "$archive"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
restart_needed=yes
compose stop -t 60 backend
tar -czf "$archive" -C /mnt/mapletrace-data/mapletrace .
restore_backend
bucket=$(cat /opt/mapletrace/backup-bucket)
# Unique object names preserve older copies; retention is managed in the bucket.
name="mapletrace-$(date -u +%Y%m%dT%H%M%SZ)-$(basename "$archive")"
rclone --config /opt/mapletrace/rclone.conf copyto --s3-no-check-bucket "$archive" "vultr:$bucket/$name"
printf 'Uploaded backup %s\n' "$name"
