# Выпуск серверного сертификата для vane.home.arpa через CA TeamHub.
#
# Скрипт ничего не публикует и не перезапускает: он только создаёт пару
# файлов рядом с сертификатом TeamHub, чтобы её можно было смонтировать в
# Nginx. Ключ CA не покидает каталог TeamHubTLS и в репозиторий не попадает.
#
# Использование:
#   .\deploy\nginx\issue-cert.ps1                # выпустить и проверить
#   .\deploy\nginx\issue-cert.ps1 -Force         # перевыпустить
#   .\deploy\nginx\issue-cert.ps1 -DryRun        # показать план без записи
#
# Что получится:
#   %LOCALAPPDATA%\TeamHubTLS\server\vane.pem        — сертификат
#   %LOCALAPPDATA%\TeamHubTLS\server\vane-key.pem    — ключ
#   %LOCALAPPDATA%\TeamHubTLS\server\vane-chain.pem  — сертификат + CA
#
# Требуется Docker: openssl берётся из alpine-образа, чтобы не ставить его
# на Windows и не зависеть от локальной версии.

param(
    [string]$TlsRoot = (Join-Path $env:LOCALAPPDATA 'TeamHubTLS'),
    [string]$HostName = 'vane.home.arpa',
    [int]$Days = 825,
    [switch]$Force,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$scriptsDir = $here

$caCert = Join-Path $TlsRoot 'ca\rootCA.pem'
$caKey = Join-Path $TlsRoot 'ca\rootCA-key.pem'

if (-not (Test-Path $caCert)) { throw "CA certificate not found: $caCert" }
if (-not (Test-Path $caKey)) { throw "CA key not found: $caKey" }

$certOut = Join-Path $TlsRoot 'server\vane.pem'
$keyOut = Join-Path $TlsRoot 'server\vane-key.pem'

if ((Test-Path $certOut) -and (Test-Path $keyOut) -and -not $Force) {
    Write-Host 'Certificate already present, use -Force to reissue:'
    Write-Host "  $certOut"
    Write-Host ''
    Write-Host 'Verify it with deploy\nginx\check-cert.ps1'
    exit 0
}

if ($DryRun) {
    Write-Host 'Dry run. Would issue:'
    Write-Host "  CA:     $caCert"
    Write-Host "  Name:   $HostName (SAN DNS:$HostName)"
    Write-Host "  Days:   $Days"
    Write-Host "  Cert:   $certOut"
    Write-Host "  Key:    $keyOut"
    Write-Host "  Script: $scriptsDir\issue-cert.sh"
    exit 0
}

docker run --rm `
    -v "${TlsRoot}:/tls" `
    -v "${scriptsDir}:/scripts:ro" `
    -e "HOST=$HostName" `
    -e "DAYS=$Days" `
    alpine:3.20 sh -c 'apk add --no-cache openssl >/dev/null 2>&1 && sh /scripts/issue-cert.sh'

if ($LASTEXITCODE -ne 0) { throw 'Certificate issuance failed' }

if (-not (Test-Path $certOut)) { throw "Certificate was not created: $certOut" }

Write-Host ''
Write-Host 'Files:'
Write-Host "  $certOut"
Write-Host "  $keyOut"
Write-Host "  $(Join-Path $TlsRoot 'server\vane-chain.pem')"
Write-Host ''
Write-Host 'Next: mount them read-only into the TeamHub Nginx container and add the vhost.'
Write-Host 'See deploy/nginx/README.md.'
