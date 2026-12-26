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

# Keep credentials out of curl's arguments and never print response bodies.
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

# The admin listener comes up before S3 has a layout.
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
        # Reject a missing or ambiguous node ID on this single-node stack.
        id=$(printf '%s' "$body" | tr -d '[:space:]' | grep -Eo '"id":"[a-f0-9]{64}"' | cut -d '"' -f 4)
        is_hex "$id" 64 || fail 'Expected one Garage node ID'
        post UpdateClusterLayout "{\"roles\":[{\"id\":\"$id\",\"zone\":\"local\",\"capacity\":10737418240,\"tags\":[]}]}"
        post ApplyClusterLayout '{"version":1}' ;;
esac

# Only a confirmed 404 authorizes creation.
request "GetKeyInfo?id=$key&showSecretKey=true"
if [ "$status" = 404 ]; then
    post ImportKey "{\"name\":\"tactus-app\",\"accessKeyId\":\"$key\",\"secretAccessKey\":\"$secret\"}"
else
    require_success
    printf '%s' "$body" | grep -Eq '"name"[[:space:]]*:[[:space:]]*"tactus-app"' ||
        fail 'Garage key has an unexpected name'
    # Keep both the response and the comparison out of process arguments.
    stored=$(printf '%s' "$body" | grep -Eo '"secretAccessKey"[[:space:]]*:[[:space:]]*"[0-9a-f]{64}"' | cut -d '"' -f 4)
    [ "$stored" = "$secret" ] || fail 'Garage credentials do not match the persisted key'
fi

# Garage v2 GetBucketInfo returns {id, keys: [{accessKeyId, permissions, ...}]}.
# Tokenize strings as units so punctuation in names cannot change the depth.
# Reset on entry to each keys[] object and decide only at its closing brace.
bucket_info() {
    printf '%s\n' "$body" | awk '
        BEGIN { target = "\"" ENVIRON["TACTUS_S3_ACCESS_KEY_ID"] "\"" }
        {
            while (match($0, /"([^"\\]|\\.)*"|[][{}:,]|[a-z0-9.+-]+/)) {
                token = substr($0, RSTART, RLENGTH)
                $0 = substr($0, RSTART + RLENGTH)
                if (token == ":") {
                    field = previous
                } else if (token == "{" || token == "[") {
                    depth++
                    if (depth == 2) keys = (field == "\"keys\"" && token == "[")
                    if (depth == 3) { matched = readable = writable = 0 }
                    if (depth == 4) permissions = (field == "\"permissions\"" && token == "{")
                } else if (token == "}" || token == "]") {
                    if (depth == 3 && keys && matched && readable && writable) granted = 1
                    depth--
                } else if (previous == ":") {
                    if (depth == 1 && field == "\"id\"") id = substr(token, 2, length(token) - 2)
                    if (depth == 3 && field == "\"accessKeyId\"") matched = (token == target)
                    if (depth == 4 && permissions) {
                        if (field == "\"read\"") readable = (token == "true")
                        if (field == "\"write\"") writable = (token == "true")
                    }
                }
                previous = token
            }
        }
        END {
            if (depth != 0) exit 1
            print id ":" (granted ? "granted" : "missing")
        }
    '
}

for bucket in tactus-media tactus-imports; do
    request "GetBucketInfo?globalAlias=$bucket"
    if [ "$status" = 404 ]; then
        post CreateBucket "{\"globalAlias\":\"$bucket\"}"
        request "GetBucketInfo?globalAlias=$bucket"
    fi
    require_success
    info=$(bucket_info) || fail 'Invalid Garage bucket response'
    id=${info%:*}
    is_hex "$id" 64 || fail 'Expected one Garage bucket ID'
    if [ "${info##*:}" = missing ]; then
        post AllowBucketKey "{\"bucketId\":\"$id\",\"accessKeyId\":\"$key\",\"permissions\":{\"read\":true,\"write\":true,\"owner\":false}}"
    fi
done
