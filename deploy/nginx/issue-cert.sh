#!/bin/sh
# Выпуск серверного сертификата vane.home.arpa через CA TeamHub.
#
# Запускается из issue-cert.ps1 внутри alpine-контейнера, где смонтирован
# каталог TeamHubTLS как /tls. Отдельным файлом — чтобы шаблон расширений и
# вызовы openssl можно было прочитать и проверить без PowerShell.
#
#   HOST=vane.home.arpa DAYS=825 sh /scripts/issue-cert.sh
#
# Создаёт /tls/server/vane.pem, vane-key.pem, vane-chain.pem.

set -e

CA=/tls/ca/rootCA.pem
CA_KEY=/tls/ca/rootCA-key.pem
OUT=/tls/server
HOST="${HOST:-vane.home.arpa}"
DAYS="${DAYS:-825}"

[ -f "$CA" ] || { echo "CA certificate not found: $CA" >&2; exit 1; }
[ -f "$CA_KEY" ] || { echo "CA key not found: $CA_KEY" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# Расширения листового сертификата: сервер, без права подписи.
cat > "$WORK/ext.cnf" <<EOF
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
subjectAltName = DNS:$HOST
EOF

cat > "$WORK/req.cnf" <<EOF
[req]
distinguished_name = dn
prompt = no

[dn]
O = Vane local
CN = $HOST
EOF

openssl req -new -newkey rsa:2048 -nodes \
    -keyout "$OUT/vane-key.pem" \
    -out "$WORK/vane.csr" \
    -config "$WORK/req.cnf" 2>/dev/null

# -CAcreateserial создаёт файл серийного номера при первом выпуске и
# использует его дальше. Указывать одновременно -CAserial нельзя.
openssl x509 -req -in "$WORK/vane.csr" \
    -CA "$CA" -CAkey "$CA_KEY" \
    -CAcreateserial \
    -out "$OUT/vane.pem" -days "$DAYS" -sha256 \
    -extfile "$WORK/ext.cnf" 2>/dev/null

chmod 600 "$OUT/vane-key.pem"
chmod 644 "$OUT/vane.pem"

# Цепочка: сертификат + CA. Нужна клиентам, у которых CA не в доверенных.
cat "$OUT/vane.pem" "$CA" > "$OUT/vane-chain.pem"
chmod 644 "$OUT/vane-chain.pem"

echo '--- issued ---'
openssl x509 -in "$OUT/vane.pem" -noout -subject -issuer -dates
openssl x509 -in "$OUT/vane.pem" -noout -ext subjectAltName
openssl verify -CAfile "$CA" "$OUT/vane.pem"
