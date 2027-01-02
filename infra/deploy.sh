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
  staging:staging) dir=infra/roots/staging-ci; prefix=ci; state_suffix=-tfstate-ci; unset CLOUDFLARE_API_TOKEN ;;
  production:production) dir=infra/roots/production; prefix=env; state_suffix=-tfstate; unset CLOUDFLARE_API_TOKEN ;;
  production:cloudflare) dir=infra/roots/cloudflare; prefix=cloudflare; state_suffix=-tfstate; [[ -n $CLOUDFLARE_API_TOKEN ]] ;;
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
project=$(jq -er --arg p "$PROJECT" '
  def complete: .projectNumber and .wifProvider and .tofuPlanServiceAccount and .tofuServiceAccount;
  select(if $p == "staging" then (.staging | complete) else
    .cloudflare.accountId and .cloudflare.zoneId and all((.staging, .production); complete)
  end) | .[$p].projectId
' infra/environments.json)
[[ $project =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]
bucket="$project$state_suffix"

# init itself can request a state manager and create a missing object.
# Require exact, nonempty live object metadata first, with no redirects.
url="https://storage.googleapis.com/storage/v1/b/$bucket/o/$prefix%2Fdefault.tfstate?fields=bucket,name,size,generation"
printf 'Authorization: Bearer %s\n' "$STATE_TOKEN" |
  curl --disable --silent --fail --max-time 30 --header @- "$url" |
  jq -e --arg b "$bucket" --arg n "$prefix/default.tfstate" '
    .bucket == $b and .name == $n and (.size | tonumber > 0) and (.generation | tonumber > 0)
  ' >/dev/null 2>&1
# Separate private bucket, immutable creates. The current object's generation
# must match even when a noncurrent generation is still readable.
plans="$project-tfplans"
base="$root-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
report="$RUNNER_TEMP/$base.txt"
store="https://storage.googleapis.com"
token=$STATE_TOKEN
unset STATE_TOKEN
request() {
  printf 'Authorization: Bearer %s\n' "$token" |
    curl --disable --silent --fail --max-time 60 --header @- "$@"
}
save() {
  local object=$1 file=$2 content=$3
  request --header "Content-Type: $content" --data-binary "@$file" \
    "$store/upload/storage/v1/b/$plans/o?uploadType=media&name=$object&ifGenerationMatch=0" |
    jq -er --arg b "$plans" --arg o "$object" '
      select(.bucket == $b and .name == $o and (.size | tonumber > 0)) |
      .generation | select(test("^[1-9][0-9]*$"))' 2>/dev/null
}
load() {
  local object=$1 generation=$2 file=$3
  [[ ! -e $file && ! -L $file ]]
  request "$store/storage/v1/b/$plans/o/$object?alt=media&ifGenerationMatch=$generation" > "$file"
  [[ -s $file ]]
}
source infra/plan-receipt.sh
if [[ $operation == apply ]]; then
  read_plan_receipt "${PLAN_RECEIPT:-}"
  load "$base.receipt" "$locator" "$report.receipt"
  verify_plan_receipt "$report.receipt" "$base" "$PLAN_RECEIPT"
  load "$base.tfplan" "$generation" "$plan"
  load "$base.txt" "$review" "$report"
  verify_plan_report "$report" "$base"
fi

tofu -chdir="$dir" init -input=false -lockfile=readonly \
  -backend-config="bucket=$bucket" -backend-config="prefix=$prefix" >/dev/null 2>&1
if [[ $operation == plan ]]; then
  [[ ! -e $plan ]]
  plan_status=0
  tofu -chdir="$dir" plan -input=false -lock=true -lock-timeout=5m -detailed-exitcode -out="$plan" >/dev/null 2>&1 || plan_status=$?
  [[ $plan_status == 0 || $plan_status == 2 ]]
fi

# Check the pinned CLI's encrypted envelope before allowing upload or apply.
[[ -f $plan && ! -L $plan ]]
jq -e 'keys == ["encrypted_data","encryption_version","meta"] and
       .encryption_version == "v0" and (.meta | keys == ["key_provider.pbkdf2.ci"]) and
       (.encrypted_data | type == "string" and length > 0)' "$plan" >/dev/null 2>&1

# Recompute this private report from the actual encrypted plan before apply.
# Values, free text, resource addresses, indices and provider errors stay local.
if [[ $operation == plan ]]; then
  created=$(date -u +%s)
  generation=$(save "$base.tfplan" "$plan" application/octet-stream)
fi
[[ $generation =~ ^[1-9][0-9]*$ ]]
digest=$(sha256sum < "$plan")
{
  printf 'Plan %s\nGeneration %s\nCreated %s UTC epoch seconds\nSHA256 %s\n' \
    "$base" "$generation" "$created" "${digest%% *}"
  tofu -chdir="$dir" show -json "$plan" 2>/dev/null |
    jq -ser --arg root "$root" '
      select(length == 1) | .[0] |
      select(.errored == false and .format_version == "1.2" and
        (has("resource_changes") == false or (.resource_changes | type == "array"))) |
      # The staging CI root has one built-in marker. A future plan shape or
      # any change or ambiguity still goes to the protected reviewer.
      (if $root == "staging" and .terraform_version == "1.13.13" and
        ((keys - ["configuration", "errored", "format_version", "planned_values", "resource_changes", "resource_drift", "output_changes", "prior_state", "terraform_version", "timestamp", "variables"]) == []) and
        (.resource_changes | type == "array" and length == 1 and all(.[];
          .address == "terraform_data.baseline" and .mode == "managed" and
          .provider_name == "terraform.io/builtin/terraform" and
          .change.actions == ["no-op"] and .previous_address == null and .change.importing == null)) and
        (.resource_drift == null or .resource_drift == []) and
        (.output_changes == null or .output_changes == {})
       then "Review: empty staging plan" else "Review: operator required" end),
      ([ .resource_changes[]? |
        select(.change.importing or .change.actions != ["no-op"]) |
        if (.type | test("^[a-z0-9_]+$")) and
           (.change.actions | length > 0 and all(. == "create" or . == "update" or . == "delete" or . == "read" or . == "no-op")) and
           (.type != "cloudflare_zone" or (.change.actions == ["no-op"] or .change.actions == ["update"]))
        then "- `\(.type)` " + (if .change.importing then "import " else "" end) + (.change.actions | join(" then "))
        else error("Unexpected resource change") end
      ] | if length == 0 then "No resource changes." else .[] end)
    ' 2>/dev/null
} > "$report.local"
if [[ $operation == apply ]]; then
  cmp -s "$report.local" "$report"
  now=$(date -u +%s)
  (( created <= now && now - created < 86400 ))
  tofu -chdir="$dir" apply -input=false -lock=true -lock-timeout=5m "$plan" >/dev/null 2>&1
else
  review=$(save "$base.txt" "$report.local" text/plain)
  [[ $review =~ ^[1-9][0-9]*$ ]]
  # Verify the stored generations against local bytes before requesting review.
  load "$base.tfplan" "$generation" "$plan.check"
  load "$base.txt" "$review" "$report.check"
  cmp -s "$plan" "$plan.check"
  cmp -s "$report.local" "$report.check"
  if [[ $root == staging ]]; then
    risk=operator
    if [[ $plan_status == 0 ]] && grep -qx 'Review: empty staging plan' "$report.local"; then risk=empty; fi
    printf 'risk=%s\n' "$risk" >> "$GITHUB_OUTPUT"
  fi
  checksum=$(sha256sum < "$report.local")
  receipt="$generation:$review:${checksum%% *}:$created"
  # Separate, write-once review locator from the protected plan job. The
  # reviewer never derives the approved generation from the live report.
  printf '%s\n%s\n' "$base" "$receipt" > "$report.receipt"
  locator=$(save "$base.receipt" "$report.receipt" text/plain)
  [[ $locator =~ ^[1-9][0-9]*$ ]]
  load "$base.receipt" "$locator" "$report.receipt.check"
  cmp -s "$report.receipt" "$report.receipt.check"
  printf '%s=%s:%s\n' "$root" "$receipt" "$locator" >> "$GITHUB_OUTPUT"
  printf '### %s\n\n' "$root" >> "$GITHUB_STEP_SUMMARY"
  tail -n +6 "$report.local" >> "$GITHUB_STEP_SUMMARY"
fi
