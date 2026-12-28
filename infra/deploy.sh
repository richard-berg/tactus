#!/usr/bin/env bash
# Only for the reviewed main-branch workflow. Do not echo provider diagnostics,
# plan values or secrets into the public job log.
set -euo pipefail
umask 077
trap 'echo "Infrastructure operation failed." >&2; exit 1' ERR
[[ $GITHUB_WORKFLOW_REF == tactus-project/tactus/.github/workflows/infra-apply.yml@refs/heads/main ]]
[[ $GITHUB_EVENT_NAME == push || $GITHUB_EVENT_NAME == workflow_dispatch ]]
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ && $GITHUB_RUN_ID =~ ^[0-9]+$ && $GITHUB_RUN_ATTEMPT == 1 ]]
[[ $PLAN_KEY =~ ^[a-f0-9]{64}$ && -n $STATE_TOKEN && -s $GOOGLE_APPLICATION_CREDENTIALS ]]
[[ $RUNNER_TEMP == /* && -d $RUNNER_TEMP ]]
operation=$1
root=$2
case "$operation:$ACCOUNT" in
  plan:tofuPlanServiceAccount|apply:tofuServiceAccount) ;;
  *) exit 1 ;;
esac
case "$PROJECT:$root" in
  staging:staging|production:production) prefix=env; unset CLOUDFLARE_API_TOKEN ;;
  production:cloudflare) prefix=cloudflare; [[ -n $CLOUDFLARE_API_TOKEN ]] ;;
  *) exit 1 ;;
esac

# Avoid ambient CLI overrides or accidental workspace creation. Bind the
# encrypted plan to one root, commit and workflow attempt. No state encryption.
unset "${!TF_@}"
export TF_WORKSPACE=default TF_IN_AUTOMATION=1 CHECKPOINT_DISABLE=1
export TF_ENCRYPTION="key_provider \"pbkdf2\" \"ci\" {
  passphrase = \"$PLAN_KEY-$root-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT\"
}
method \"aes_gcm\" \"ci\" { keys = key_provider.pbkdf2.ci }
plan {
  method = method.aes_gcm.ci
  enforced = true
}"
unset PLAN_KEY

plan="$RUNNER_TEMP/$root.tfplan"
dir="infra/roots/$root"
bucket=$(jq -er --arg p "$PROJECT" '
  select(.cloudflare.accountId and .cloudflare.zoneId and
    all((.staging, .production); .projectNumber and .wifProvider and .tofuPlanServiceAccount and .tofuServiceAccount)) |
  .[$p].projectId + "-tfstate"
' infra/environments.json)
[[ $bucket =~ ^[a-z][a-z0-9-]+-tfstate$ ]]

# init itself can request a state manager and create a missing object.
# Require exact, nonempty live object metadata first, with no redirects.
url="https://storage.googleapis.com/storage/v1/b/$bucket/o/$prefix%2Fdefault.tfstate?fields=bucket,name,size,generation"
printf 'Authorization: Bearer %s\n' "$STATE_TOKEN" |
  curl --disable --silent --fail --max-time 30 --header @- "$url" |
  jq -e --arg b "$bucket" --arg n "$prefix/default.tfstate" '
    .bucket == $b and .name == $n and (.size | tonumber > 0) and (.generation | tonumber > 0)
  ' >/dev/null 2>&1
unset STATE_TOKEN

tofu -chdir="$dir" init -input=false -lockfile=readonly \
  -backend-config="bucket=$bucket" -backend-config="prefix=$prefix" >/dev/null 2>&1
if [[ $operation == plan ]]; then
  [[ ! -e $plan ]]
  tofu -chdir="$dir" plan -input=false -lock=true -lock-timeout=5m -out="$plan" >/dev/null 2>&1
fi

# Check the pinned CLI's encrypted envelope before allowing upload or apply.
[[ -f $plan && ! -L $plan ]]
jq -e 'keys == ["encrypted_data","encryption_version","meta"] and
       .encryption_version == "v0" and (.meta | keys == ["key_provider.pbkdf2.ci"]) and
       (.encrypted_data | type == "string" and length > 0)' "$plan" >/dev/null 2>&1

if [[ $operation == apply ]]; then
  tofu -chdir="$dir" apply -input=false -lock=true -lock-timeout=5m "$plan" >/dev/null 2>&1
else
  # Never print raw JSON (includes sensitive values) or provider-controlled
  # instance keys. Include import even when the resource otherwise has no diff.
  printf '### %s\n\n' "$root" >> "$GITHUB_STEP_SUMMARY"
  tofu -chdir="$dir" show -json "$plan" 2>/dev/null |
    jq -er '
      select(.errored == false and .format_version != null) |
      [ .resource_changes[]? |
        select(.change.importing or .change.actions != ["no-op"]) |
        if (.type | test("^[a-z0-9_]+$")) and
           (.change.actions | length > 0 and all(. == "create" or . == "update" or . == "delete" or . == "read" or . == "no-op")) and
           (.type != "cloudflare_zone" or (.change.actions == ["no-op"] or .change.actions == ["update"]))
        then "- `\(.type)` " + (if .change.importing then "import " else "" end) + (.change.actions | join(" then "))
        else error("Unexpected resource change") end
      ] | if length == 0 then "No resource changes." else .[] end
    ' >> "$GITHUB_STEP_SUMMARY" 2>/dev/null
fi
