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

# Takip sorgusunun hız sınırı: yalnızca pozitif tam sayı kabul edilir, aksi halde varsayılan (60) kullanılır
LIMIT="${TRACKING_RATE_LIMIT_PER_MINUTE:-60}"
case "$LIMIT" in
  ''|*[!0-9]*|0) echo "TRACKING_RATE_LIMIT_PER_MINUTE geçersiz ('$LIMIT'), varsayılan 60 kullanılıyor" >&2; LIMIT=60 ;;
esac
sed -i "s/__TRACKING_RATE_LIMIT__/$LIMIT/" "$OUTPUT"
echo "Takip sorgusu hız sınırı: IP başına dakikada $LIMIT istek"

export KONG_DECLARATIVE_CONFIG="$OUTPUT"
exec /docker-entrypoint.sh kong docker-start
