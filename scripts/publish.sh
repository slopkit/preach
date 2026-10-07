#!/usr/bin/env bash
# Upload a built Starlight site into a SlopKit Push static site's S3 bucket
# under a key prefix, so it is served on that site's existing domain.
#
# Push static deploys use `rclone copy`, never sync --delete, so these keys
# survive every redeploy of the website.
#
# Upload path: local rclone if present, else an in-cluster rclone pod driven by
# kubectl. The kubectl path needs no Nix, so publish can run on a k8s runner.
#
# Environment:
#   PREACH_DIST              Directory to upload (default: dist)
#   PREACH_PREFIX            Key prefix in the bucket (default: docs)
#   PREACH_TARGET_APP        Target app name (namespace and secret prefix) [required]
#   PREACH_TARGET_NAMESPACE  Namespace (default: PREACH_TARGET_APP)
#   PREACH_TARGET_SECRET     S3 secret name (default: <app>-s3)
#   PUSH_S3_ENDPOINT         Override the endpoint from the secret
set -euo pipefail

DIST="${PREACH_DIST:-dist}"
APP="${PREACH_TARGET_APP:?PREACH_TARGET_APP is required}"
NS="${PREACH_TARGET_NAMESPACE:-$APP}"
SECRET="${PREACH_TARGET_SECRET:-${APP}-s3}"
PREFIX="${PREACH_PREFIX:-docs}"
PREFIX="${PREFIX#/}"
PREFIX="${PREFIX%/}"

[ -d "$DIST" ] || { echo "preach: dist directory not found: $DIST" >&2; exit 1; }

secret_b64() {
  kubectl get secret "$SECRET" -n "$NS" -o jsonpath="{.data.$1}" 2>/dev/null
}

secret_field() {
  local b64
  b64="$(secret_b64 "$1")"
  [ -n "$b64" ] || { echo "preach: secret ${SECRET} has no key $1" >&2; return 1; }
  base64 -d <<<"$b64"
}

# Rewrite foo.bar.svc[:port] to the ClusterIP of service foo in namespace bar.
resolve_endpoint() {
  local endpoint="$1" scheme rest hostport host port path="" ns svc ip
  [ -n "${PUSH_S3_ENDPOINT:-}" ] && { printf '%s\n' "$PUSH_S3_ENDPOINT"; return 0; }
  case "$endpoint" in http://*|https://*) ;; *) printf '%s\n' "$endpoint"; return 0 ;; esac
  scheme="${endpoint%%://*}"
  rest="${endpoint#*://}"
  hostport="${rest%%/*}"
  [ "$hostport" != "$rest" ] && path="/${rest#*/}"
  if [[ "$hostport" == *:* ]]; then host="${hostport%%:*}"; port="${hostport#*:}"; else host="$hostport"; port=""; fi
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
  if [ -n "$port" ]; then printf '%s://%s:%s%s\n' "$scheme" "$ip" "$port" "$path"
  else printf '%s://%s%s\n' "$scheme" "$ip" "$path"; fi
}

configure_rclone_env() {
  export RCLONE_CONFIG_DST_TYPE=s3
  export RCLONE_CONFIG_DST_PROVIDER=Other
  export RCLONE_CONFIG_DST_ACCESS_KEY_ID="$access"
  export RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$secret_key"
  export RCLONE_CONFIG_DST_ENDPOINT="$endpoint"
  export RCLONE_CONFIG_DST_REGION="$region"
  export RCLONE_CONFIG_DST_FORCE_PATH_STYLE=true
}

upload_local() {
  configure_rclone_env
  if command -v rclone >/dev/null 2>&1; then
    rclone copy "$DIST" "dst:${bucket}/${PREFIX}" --s3-endpoint "$endpoint"
  else
    nix run --impure nixpkgs#rclone -- copy "$DIST" "dst:${bucket}/${PREFIX}" --s3-endpoint "$endpoint"
  fi
}

upload_via_pod() {
  local loader="preach-loader"
  local image="docker.io/rclone/rclone:1.69.3"
  local override rel parent
  override="$(printf '{"spec":{"containers":[{"name":"loader","image":"%s","command":["/bin/sh","-c","sleep 600"],"envFrom":[{"secretRef":{"name":"%s"}}],"volumeMounts":[{"name":"content","mountPath":"/tmp/content"}]}],"volumes":[{"name":"content","emptyDir":{}}]}}' "$image" "$SECRET")"

  kubectl delete pod "$loader" -n "$NS" --ignore-not-found=true --wait=false >/dev/null 2>&1 || true
  kubectl run "$loader" -n "$NS" --image="$image" --restart=Never --overrides="$override"
  kubectl wait --for=condition=Ready "pod/${loader}" -n "$NS" --timeout=120s

  # Copy file by file: kubectl cp directory semantics vary across versions, and
  # the key layout must match the URL prefix exactly.
  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    parent="$(dirname "$rel")"
    [ "$parent" = "." ] || kubectl exec -n "$NS" "$loader" -- mkdir -p "/tmp/content/${parent}"
    kubectl cp "$DIST/$rel" "${NS}/${loader}:/tmp/content/${rel}"
  done < <(cd "$DIST" && find . -type f | sed 's|^\./||')

  kubectl exec -n "$NS" "$loader" -- /bin/sh -c "
    set -eu
    export RCLONE_CONFIG_DST_TYPE=s3
    export RCLONE_CONFIG_DST_PROVIDER=Other
    export RCLONE_CONFIG_DST_ACCESS_KEY_ID=\"\$AWS_ACCESS_KEY_ID\"
    export RCLONE_CONFIG_DST_SECRET_ACCESS_KEY=\"\$AWS_SECRET_ACCESS_KEY\"
    export RCLONE_CONFIG_DST_ENDPOINT=\"\$AWS_ENDPOINT_URL\"
    export RCLONE_CONFIG_DST_REGION=\"\${AWS_DEFAULT_REGION:-garage}\"
    export RCLONE_CONFIG_DST_FORCE_PATH_STYLE=true
    rclone copy /tmp/content dst:${bucket}/${PREFIX}
  "
  kubectl delete pod "$loader" -n "$NS" --wait=false >/dev/null 2>&1 || true
}

command -v kubectl >/dev/null 2>&1 || {
  echo "preach: kubectl is required to read the target secret" >&2; exit 1; }

echo "--- Preach: uploading ${DIST} to ${APP}:${PREFIX} ---"
access="$(secret_field AWS_ACCESS_KEY_ID)"
secret_key="$(secret_field AWS_SECRET_ACCESS_KEY)"
endpoint="$(secret_field AWS_ENDPOINT_URL)"
bucket="$(secret_field BUCKET)"
region="$(secret_b64 AWS_DEFAULT_REGION | base64 -d 2>/dev/null || true)"
region="${region:-garage}"
endpoint="$(resolve_endpoint "$endpoint")"

if command -v rclone >/dev/null 2>&1; then
  echo "  upload: local rclone"
  upload_local
else
  echo "  upload: in-cluster rclone pod"
  upload_via_pod
fi
echo "--- Preach: done ---"
