#!/usr/bin/env bash
# Upload a built preach site into a SlopKit Push static site's S3 bucket under
# a key prefix, so it is served on that website's existing domain.
#
# Guard: the prefix must be empty or already contain the `.preach` marker that
# preach writes into dist. This refuses to take over a prefix another system
# owns (for example a hand-written /docs/). A prefix that cannot be listed is
# refused too.
#
# Sync (not copy) so removed pages are pruned; only the owned prefix is touched.
#
# Upload path: local rclone if present, else an in-cluster rclone pod driven by
# kubectl. The kubectl path needs no Nix.
#
# Environment:
#   PREACH_DIST              Directory to upload (default: dist)
#   PREACH_PREFIX            Key prefix in the bucket (default: docs)
#   PREACH_TARGET_APP        Target app name (namespace and secret prefix) [required]
#   PREACH_TARGET_NAMESPACE  Namespace (default: PREACH_TARGET_APP)
#   PREACH_TARGET_SECRET     S3 secret name (default: <app>-s3)
#   PUSH_DEPLOY_KUBECONFIG_<APP>  Kubeconfig of the target app (CI File variable)
#   PUSH_S3_ENDPOINT         Override the endpoint from the secret
set -euo pipefail

DIST="${PREACH_DIST:-dist}"
APP="${PREACH_TARGET_APP:?PREACH_TARGET_APP is required}"
NS="${PREACH_TARGET_NAMESPACE:-$APP}"
SECRET="${PREACH_TARGET_SECRET:-${APP}-s3}"
PREFIX="${PREACH_PREFIX:-docs}"
PREFIX="${PREFIX#/}"
PREFIX="${PREFIX%/}"

# The target app's own deploy key when this project has it.
key_var="PUSH_DEPLOY_KUBECONFIG_$(tr 'a-z-' 'A-Z_' <<<"$APP")"
if [ -n "${!key_var:-}" ]; then
  export KUBECONFIG="${!key_var}"
fi

[ -d "$DIST" ] || { echo "preach: dist directory not found: $DIST" >&2; exit 1; }
[ -f "$DIST/.preach" ] || { echo "preach: dist/.preach marker missing; refusing to publish" >&2; exit 1; }

# Self-heal: an extracted artifact may be read-only from an older run.
chmod -R u+w "$DIST" 2>/dev/null || true

secret_b64() {
  kubectl get secret "$SECRET" -n "$NS" -o jsonpath="{.data.$1}" 2>/dev/null
}

secret_field() {
  local b64
  b64="$(secret_b64 "$1")"
  [ -n "$b64" ] || { echo "preach: secret ${SECRET} has no key $1" >&2; return 1; }
  base64 -d <<<"$b64"
}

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
  ns="${host#*.}"; svc="${host%%.*}"
  ip="$(kubectl get svc "$svc" -n "$ns" -o jsonpath='{.spec.clusterIP}' 2>/dev/null || true)"
  if [ -z "$ip" ] || [ "$ip" = "None" ]; then printf '%s\n' "$endpoint"; return 0; fi
  if [ -n "$port" ]; then printf '%s://%s:%s%s\n' "$scheme" "$ip" "$port" "$path"
  else printf '%s://%s%s\n' "$scheme" "$ip" "$path"; fi
}

# Shared by the local and in-pod paths. Expects RCLONE_CONFIG_DST_* and BUCKET.
guard_and_sync() {
  local source="$1" endpoint="$2" listing
  # An empty prefix lists as nothing with exit 0; an error says nothing about it.
  if ! listing="$(rclone lsf "dst:${bucket}/${PREFIX}" --s3-endpoint "$endpoint")"; then
    echo "preach: refusing to sync; cannot list ${PREFIX}" >&2
    return 1
  fi
  if [ -z "$listing" ]; then
    echo "  prefix ${PREFIX} is empty; claiming it"
  elif grep -qx '.preach' <<<"$listing"; then
    echo "  prefix ${PREFIX} has the .preach marker"
  else
    echo "preach: refusing to sync ${PREFIX}; it has content but no .preach marker" >&2
    return 1
  fi
  rclone sync "$source" "dst:${bucket}/${PREFIX}" --s3-endpoint "$endpoint"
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
  guard_and_sync "$DIST" "$endpoint"
}

upload_via_pod() {
  local loader="preach-loader-${CI_JOB_ID:-$$}"
  local image="docker.io/rclone/rclone:1.69.3"
  local override rel parent
  override="$(printf '{"spec":{"containers":[{"name":"loader","image":"%s","command":["/bin/sh","-c","sleep 600"],"envFrom":[{"secretRef":{"name":"%s"}}],"volumeMounts":[{"name":"content","mountPath":"/tmp/content"}]}],"volumes":[{"name":"content","emptyDir":{}}]}}' "$image" "$SECRET")"

  # Clear leftovers (a legacy fixed name, and any labelled pod) and wait, so the
  # run below cannot race a terminating pod.
  kubectl delete pod -n "$NS" preach-loader --ignore-not-found=true --wait=true >/dev/null 2>&1 || true
  kubectl delete pod -n "$NS" -l preach-loader=true --ignore-not-found=true --wait=true >/dev/null 2>&1 || true
  trap "kubectl delete pod $loader -n $NS --ignore-not-found=true --wait=false >/dev/null 2>&1 || true" EXIT

  kubectl run "$loader" -n "$NS" --image="$image" --restart=Never --labels=preach-loader=true --overrides="$override"
  kubectl wait --for=condition=Ready "pod/${loader}" -n "$NS" --timeout=120s

  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    parent="$(dirname "$rel")"
    [ "$parent" = "." ] || kubectl exec -n "$NS" "$loader" -- mkdir -p "/tmp/content/${parent}"
    kubectl cp "$DIST/$rel" "${NS}/${loader}:/tmp/content/${rel}"
  done < <(cd "$DIST" && find . -type f | sed 's|^\./||')

  local staged
  staged="$(kubectl exec -n "$NS" "$loader" -- find /tmp/content -type f 2>/dev/null | wc -l)"
  echo "  staged ${staged} file(s)"

  kubectl exec -n "$NS" "$loader" -- /bin/sh -c '
    set -eu
    export RCLONE_CONFIG_DST_TYPE=s3
    export RCLONE_CONFIG_DST_PROVIDER=Other
    export RCLONE_CONFIG_DST_ACCESS_KEY_ID="$AWS_ACCESS_KEY_ID"
    export RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$AWS_SECRET_ACCESS_KEY"
    export RCLONE_CONFIG_DST_ENDPOINT="$AWS_ENDPOINT_URL"
    export RCLONE_CONFIG_DST_REGION="${AWS_DEFAULT_REGION:-garage}"
    export RCLONE_CONFIG_DST_FORCE_PATH_STYLE=true
    prefix="'"$PREFIX"'"; bucket="$BUCKET"; endpoint="$AWS_ENDPOINT_URL"
    if ! listing="$(rclone lsf "dst:${bucket}/${prefix}" --s3-endpoint "$endpoint")"; then
      echo "preach: refusing to sync; cannot list ${prefix}" >&2
      exit 1
    fi
    if [ -z "$listing" ]; then
      echo "  prefix ${prefix} is empty; claiming it"
    elif printf '%s\n' "$listing" | grep -qx '.preach'; then
      echo "  prefix ${prefix} has the .preach marker"
    else
      echo "preach: refusing to sync ${prefix}; it has content but no .preach marker" >&2
      exit 1
    fi
    rclone sync /tmp/content "dst:${bucket}/${prefix}" --s3-endpoint "$endpoint"
    # Remove a debug probe left in the bucket root by an earlier run.
    rclone deletefile "dst:${bucket}/preach-probe.txt" --s3-endpoint "$endpoint" >/dev/null 2>&1 || true
  '
  kubectl delete pod "$loader" -n "$NS" --wait=false >/dev/null 2>&1 || true
}

command -v kubectl >/dev/null 2>&1 || {
  echo "preach: kubectl is required to read the target secret" >&2; exit 1; }

echo "--- Preach: publishing ${DIST} to ${APP}:${PREFIX} ---"
access="$(secret_field AWS_ACCESS_KEY_ID)"
secret_key="$(secret_field AWS_SECRET_ACCESS_KEY)"
endpoint_raw="$(secret_field AWS_ENDPOINT_URL)"
bucket="$(secret_field BUCKET)"
region="$(secret_b64 AWS_DEFAULT_REGION | base64 -d 2>/dev/null || true)"
region="${region:-garage}"
endpoint="$(resolve_endpoint "$endpoint_raw")"

if command -v rclone >/dev/null 2>&1; then
  echo "  upload: local rclone"
  upload_local
else
  echo "  upload: in-cluster rclone pod"
  upload_via_pod
fi
echo "--- Preach: done ---"
