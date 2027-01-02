#!/usr/bin/env bash
# Run from reviewed main with the operator's own GCS read identity.
set -euo pipefail
umask 077
trap 'echo "Plan inspection failed." >&2; exit 1' ERR
if [[ $# != 4 ]]; then
  echo "Usage: bash infra/inspect-plan.sh ROOT MAIN_SHA RUN_ID RECEIPT_GENERATION" >&2
  exit 1
fi
root=$1 commit=$2 run=$3 requested_locator=$4
case "$root" in
  staging) project=staging ;;
  production|cloudflare) project=production ;;
  *) exit 1 ;;
esac
[[ $commit =~ ^[a-f0-9]{40}$ && $run =~ ^[1-9][0-9]*$ && $requested_locator =~ ^[1-9][0-9]*$ ]]
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
source infra/plan-receipt.sh

bucket=$(jq -er --arg project "$project" '.[$project].projectId + "-tfplans"' infra/environments.json)
[[ $bucket =~ ^[a-z][a-z0-9-]+-tfplans$ ]]
base="$root-$commit-$run-1"
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
token=$(gcloud auth print-access-token --quiet 2>/dev/null)
[[ $token =~ ^[[:graph:]]+$ ]]

load_review_object() {
  local extension=$1 pin=$2 path=$3
  local endpoint="https://storage.googleapis.com/storage/v1/b/$bucket/o/$base.$extension"
  printf 'Authorization: Bearer %s\n' "$token" |
    curl --disable --silent --fail --max-time 30 --max-filesize 1048576 --header @-       "$endpoint?alt=media&ifGenerationMatch=$pin" > "$path"
  [[ -s $path ]]
}
load_review_object receipt "$requested_locator" "$temp/receipt"
receipt="$(sed -n '2p' "$temp/receipt"):$requested_locator"
read_plan_receipt "$receipt"
verify_plan_receipt "$temp/receipt" "$base" "$receipt"
load_review_object txt "$review" "$temp/report"
verify_plan_report "$temp/report" "$base"
cat -- "$temp/report"
printf '\nReport generation %s\nReceipt generation %s\nReport SHA256 %s\n' "$review" "$locator" "$expected"
