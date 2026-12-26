#!/bin/sh
# Run with the pinned curl image's /bin/sh and BusyBox utilities.
set -eu

fail() {
    printf '%s\n' "$1" >&2
    exit 1
}

# Only these alphabets may enter the header and JSON below.
is_hex() {
    case "$1" in
        *[!0-9a-f]*) return 1 ;;
    esac
    [ "${#1}" -eq "$2" ]
}

key=${TACTUS_S3_ACCESS_KEY_ID:-}
secret=${TACTUS_S3_SECRET_ACCESS_KEY:-}
is_hex "${GARAGE_ADMIN_TOKEN:-}" 64 || fail 'Invalid Garage admin token format'
[ "${key#GK}" != "$key" ] && is_hex "${key#GK}" 24 || fail 'Invalid Garage key ID format'
is_hex "$secret" 64 || fail 'Invalid Garage secret key format'

# Keep the token and request body out of curl's arguments. Never print responses,
# including error bodies. Only a confirmed 404 authorizes creating a resource.
request() {
    path=$1
    payload=${2:-}
    set --
    if [ -n "$payload" ]; then
        set -- --data-binary @/dev/fd/3
    fi
    reply=$(curl -q --silent --noproxy '*' --connect-timeout 2 --max-time 5 \
        --header @- --write-out ':%{http_code}' "$@" "http://garage:3903/v2/$path" <<HEADERS 3<<BODY
Authorization: Bearer $GARAGE_ADMIN_TOKEN
Content-Type: application/json
HEADERS
$payload
BODY
    ) || reply=:000
    status=${reply##*:}
    body=${reply%:*}
}

require_success() {
    case "$status" in
        2??) ;;
        *) fail 'Garage admin request failed' ;;
    esac
}

post() {
    request "$1" "$2"
    require_success
}

# On this single node, the unassigned node and each bucket have one 64-hex
# id. Reject missing or ambiguous matches before submitting any change.
single_id() {
    id=$(printf '%s' "$body" | tr -d '[:space:]' | grep -Eo '"id":"[a-f0-9]{64}"' | cut -d '"' -f 4)
    is_hex "$id" 64 || fail 'Expected one Garage resource ID'
}

# The admin listener is available before S3 has a layout. Waiting for S3 here
# would deadlock the first boot.
attempt=0
while :; do
    request GetClusterStatus
    case "$status" in
        000|5??)
            attempt=$((attempt + 1))
            [ "$attempt" -lt 30 ] || fail 'Garage admin startup timed out'
            sleep 2 ;;
        *) require_success; break ;;
    esac
done

version=$(printf '%s' "$body" | tr -d '[:space:]' | grep -Eo '"layoutVersion":[0-9]+' | cut -d : -f 2)
case "$version" in
    ''|*[!0-9]*) fail 'Missing Garage layout version' ;;
    0)
        single_id
        post UpdateClusterLayout "[{\"id\":\"$id\",\"zone\":\"local\",\"capacity\":10737418240,\"tags\":[]}]"
        post ApplyClusterLayout '{"version":1}' ;;
esac

request "GetKeyInfo?id=$key"
if [ "$status" = 404 ]; then
    post ImportKey "{\"name\":\"tactus-app\",\"accessKeyId\":\"$key\",\"secretAccessKey\":\"$secret\"}"
else
    require_success
    printf '%s' "$body" | grep -Eq '"name"[[:space:]]*:[[:space:]]*"tactus-app"' ||
        fail 'Garage key has an unexpected name'
fi

# Check read and write on the same key. Other keys on a bucket must not
# satisfy the check. Garage v2 returns one permissions object per key.
has_access() {
    printf '%s' "$body" | tr -d '[:space:]' | awk -F '"accessKeyId":' -v key="$key" '
        {
            for (i = 2; i <= NF; i++) {
                if (index($i, "\"" key "\"") == 1 &&
                    $i ~ /"permissions":\{[^}]*"read":true/ &&
                    $i ~ /"permissions":\{[^}]*"write":true/) allowed = 1
            }
        }
        END { exit !allowed }
    '
}

for bucket in tactus-media tactus-imports; do
    request "GetBucketInfo?globalAlias=$bucket"
    if [ "$status" = 404 ]; then
        post CreateBucket "{\"globalAlias\":\"$bucket\"}"
        request "GetBucketInfo?globalAlias=$bucket"
    fi
    require_success
    single_id
    if ! has_access; then
        post AllowBucketKey "{\"bucketId\":\"$id\",\"accessKeyId\":\"$key\",\"permissions\":{\"read\":true,\"write\":true,\"owner\":false}}"
    fi
done
