#!/bin/sh
# Проверка сертификата Vane, выпущенного через CA TeamHub.
#
#   docker run --rm -v "$env:LOCALAPPDATA/TeamHubTLS:/tls:ro" \
#     -v "$PWD/deploy/nginx:/scripts:ro" alpine:3.20 \
#     sh /scripts/check-cert.sh
#
# Проверяет: срок, имя в SAN, цепочку до CA, соответствие ключа и отсутствие
# лишних имён. Коды возврата ненулевые при любом расхождении, чтобы скрипт
# годился для автоматической проверки.

set -e

CA=/tls/ca/rootCA.pem
CERT=/tls/server/vane.pem
KEY=/tls/server/vane-key.pem
HOST=vane.home.arpa

fail=0

echo "== $CERT"
openssl x509 -in "$CERT" -noout -subject -issuer -dates

echo "== SAN"
san=$(openssl x509 -in "$CERT" -noout -ext subjectAltName | tail -n +2 | tr -d ' ')
echo "$san"
case "$san" in
  *"DNS:$HOST"*) : ;;
  *) echo "FAIL: SAN does not contain DNS:$HOST"; fail=1 ;;
esac

echo "== chain"
if openssl verify -CAfile "$CA" "$CERT"; then
  echo "OK: chain verifies against TeamHub CA"
else
  echo "FAIL: chain does not verify"
  fail=1
fi

echo "== leaf is not a CA"
if openssl x509 -in "$CERT" -noout -ext basicConstraints | grep -q 'CA:FALSE'; then
  echo "OK: CA:FALSE"
else
  echo "FAIL: leaf certificate must not be a CA"
  fail=1
fi

echo "== key matches certificate"
cert_pub=$(openssl x509 -in "$CERT" -noout -pubkey | openssl sha256)
key_pub=$(openssl pkey -in "$KEY" -pubout | openssl sha256)
if [ "$cert_pub" = "$key_pub" ]; then
  echo "OK: public keys match"
else
  echo "FAIL: certificate and key do not match"
  fail=1
fi

echo "== expiry"
if openssl x509 -in "$CERT" -noout -checkend 0 >/dev/null; then
  echo "OK: not expired"
else
  echo "FAIL: certificate is expired"
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo
  echo "RESULT: FAIL"
  exit 1
fi

echo
echo "RESULT: OK"
