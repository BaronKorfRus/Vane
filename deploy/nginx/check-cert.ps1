# Проверка сертификата Vane, выпущенного через CA TeamHub.
#
#   .\deploy\nginx\check-cert.ps1
#   .\deploy\nginx\check-cert.ps1 -TlsRoot D:\TeamHubTLS
#
# Проверяет срок, имя в SAN, цепочку до CA, соответствие ключа и что
# сертификат не является CA. Ненулевой код возврата при любом расхождении.

param(
    [string]$TlsRoot = (Join-Path $env:LOCALAPPDATA 'TeamHubTLS')
)

$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path (Join-Path $TlsRoot 'server\vane.pem'))) {
    throw "Certificate not found: $(Join-Path $TlsRoot 'server\vane.pem'). Run issue-cert.ps1 first."
}

docker run --rm `
    -v "${TlsRoot}:/tls:ro" `
    -v "${here}:/scripts:ro" `
    alpine:3.20 sh -c 'apk add --no-cache openssl >/dev/null 2>&1 && sh /scripts/check-cert.sh'

if ($LASTEXITCODE -ne 0) { throw 'Certificate check failed' }
