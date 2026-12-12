#!/bin/sh
# Kong konteynerinin açılış betiği: JWT açık anahtarını şablondaki yer tutucunun yerine
# (YAML girintisini koruyarak) yazar, ardından Kong'u normal şekilde başlatır.
set -eu

KEY_FILE=/run/secrets/jwt_public_key
TEMPLATE=/kong/kong.template.yml
OUTPUT=/tmp/kong.yml

awk -v keyfile="$KEY_FILE" '
  /^[ \t]*__JWT_PUBLIC_KEY__[ \t]*$/ {
    indent = $0
    sub(/__JWT_PUBLIC_KEY__.*/, "", indent)
    while ((getline line < keyfile) > 0) {
      sub(/\r$/, "", line)
      if (line != "") print indent line
    }
    close(keyfile)
    next
  }
  { print }
' "$TEMPLATE" > "$OUTPUT"

export KONG_DECLARATIVE_CONFIG="$OUTPUT"
exec /docker-entrypoint.sh kong docker-start
