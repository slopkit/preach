#!/usr/bin/env bash
# Upload a built Starlight site into a SlopKit Push static site's S3 bucket
# under a key prefix, so it is served on that site's existing domain.
#
# Push static deploys use `rclone copy`, never sync --delete, so these keys
# survive every redeploy of the website.
#
# Environment:
#   PREACH_DIST            Directory to upload (default: dist)
#   PREACH_PREFIX          Key prefix in the bucket (default: docs)
#   PREACH_TARGET_APP      Target app name (namespace and secret prefix) [required]
#   PREACH_TARGET_NAMESPACE  Namespace (default: PREACH_TARGET_APP)
#   PREACH_TARGET_SECRET   S3 secret name (default: <app>-s3)
#   PUSH_S3_ENDPOINT       Override the endpoint from the secret
set -euo pipefail

DIST="${PREACH_DIST:-dist}"
PREFIX="${PREACH_PREFIX:-docs}"
APP="${PREACH_TARGET_APP:?PREACH_TARGET_APP is required}"
NS="${PREACH_TARGET_NAMESPACE:-$APP}"
SECRET="${PREACH_TARGET_SECRET:-${APP}-s3}"
PREFIX="${PREFIX#/}"
PREFIX="${PREFIX%/}"

[ -d "$DIST" ] || { echo "preach: dist directory not found: $DIST" >&2; exit 1; }

rclone_cmd() {
  if command -v rclone >/dev/null 2>&1; then
    rclone "$@"
  else
    nix run --impure nixpkgs#rclone -- "$@"
  fi
}

secret_field() {
  local json="$1" key="$2"
  local b64
  b64="$(jq -r --arg k "$key" '.data[$k] // empty' <<<"$json")"
  [ -n "$b64" ] || { echo "preach: secret key ${key} missing" >&2; return 1; }
  base64 -d <<<"$b64"
}

rewrite_cluster_dns() {
  local url="$1" cluster_ip="$2"
  local scheme rest hostport host port path=""
  case "$url" in http://*|https://*) ;; *) printf '%s\n' "$url"; return 0 ;; esac
  scheme="${url%%://*}"
  rest="${url#*://}"
  hostport="${rest%%/*}"
  [ "$hostport" != "$rest" ] && path="/${rest#*/}"
  if [[ "$hostport" == *:* ]]; then host="${hostport%%:*}"; port="${hostport#*:}"; else host="$hostport"; port=""; fi
  case "$host" in
    *.svc.cluster.local|*.svc)
      if [ -n "$port" ]; then printf '%s://%s:%s%s\n' "$scheme" "$cluster_ip" "$port" "$path"
      else printf '%s://%s%s\n' "$scheme" "$cluster_ip" "$path"; fi ;;
    *) printf '%s\n' "$url" ;;
  esac
}

resolve_endpoint() {
  local endpoint="$1" rest hostport host ns svc ip
  [ -n "${PUSH_S3_ENDPOINT:-}" ] && { printf '%s\n' "$PUSH_S3_ENDPOINT"; return 0; }
  rest="${endpoint#*://}"
  hostport="${rest%%/*}"
  host="${hostport%%:*}"
  case "$host" in
    *.svc.cluster.local) host="${host%.svc.cluster.local}" ;;
    *.svc) host="${host%.svc}" ;;
    *) printf '%s\n' "$endpoint"; return 0 ;;
  esac
  [[ "$host" == *.* ]] || { printf '%s\n' "$endpoint"; return 0; }
  ns="${host#*.}"
  svc="${host%%.*}"
  ip="$(kubectl get svc "$svc" -n "$ns" -o jsonpath='{.spec.clusterIP}' 2>/dev/null || true)"
  if [ -z "$ip" ] || [ "$ip" = "None" ]; then printf '%s\n' "$endpoint"; return 0; fi
  rewrite_cluster_dns "$endpoint" "$ip"
}

echo "--- Preach: uploading ${DIST} to ${APP}/${PREFIX} ---"
json="$(kubectl get secret "$SECRET" -n "$NS" -o json)"
access="$(secret_field "$json" AWS_ACCESS_KEY_ID)"
secret_key="$(secret_field "$json" AWS_SECRET_ACCESS_KEY)"
endpoint="$(secret_field "$json" AWS_ENDPOINT_URL)"
bucket="$(secret_field "$json" BUCKET)"
region="$(secret_field "$json" AWS_DEFAULT_REGION || true)"
region="${region:-garage}"
endpoint="$(resolve_endpoint "$endpoint")"

export RCLONE_CONFIG_DST_TYPE=s3
export RCLONE_CONFIG_DST_PROVIDER=Other
export RCLONE_CONFIG_DST_ACCESS_KEY_ID="$access"
export RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$secret_key"
export RCLONE_CONFIG_DST_ENDPOINT="$endpoint"
export RCLONE_CONFIG_DST_REGION="$region"
export RCLONE_CONFIG_DST_FORCE_PATH_STYLE=true

rclone_cmd copy "$DIST" "dst:${bucket}/${PREFIX}" --s3-endpoint "$endpoint"
echo "--- Preach: done ---"
