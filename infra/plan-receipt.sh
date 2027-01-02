# The deploy and inspection entry points supply a trusted bucket, object stem,
# and receipt generation. Keep the timestamp, digest and generation checks equal.
read_plan_receipt() {
  local receipt=$1 now
  [[ $receipt =~ ^([1-9][0-9]*):([1-9][0-9]*):([0-9a-f]{64}):([1-9][0-9]{9}):([1-9][0-9]*)$ ]]
  generation=${BASH_REMATCH[1]}
  review=${BASH_REMATCH[2]}
  expected=${BASH_REMATCH[3]}
  created=${BASH_REMATCH[4]}
  locator=${BASH_REMATCH[5]}
  now=$(date -u +%s)
  (( created <= now && now - created < 86400 ))
}

verify_plan_receipt() {
  local receipt_file=$1 stem=$2 receipt=$3
  printf '%s\n%s\n' "$stem" "${receipt%:*}" | cmp -s - "$receipt_file"
}

verify_plan_report() {
  local report_file=$1 stem=$2
  [[ $(sha256sum < "$report_file") == "$expected  -" ]]
  printf 'Plan %s\nGeneration %s\nCreated %s UTC epoch seconds\n' "$stem" "$generation" "$created" |
    cmp -s - <(head -n 3 "$report_file")
}
