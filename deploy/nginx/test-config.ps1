# Проверка конфигурации Nginx для vane.home.arpa без затрагивания TeamHub.
#
# Собирает во временном каталоге конфигурацию из трёх частей:
#   1. frontend/nginx.win-https.conf проекта team-int-hub (как есть);
#   2. deploy/nginx/vane.home.arpa.conf (этот репозиторий);
#   3. сгенерированный nginx.conf с http-блоком, путями и resolver.
#
# Затем запускает `nginx -t` в отдельном контейнере nginx:stable-alpine.
# Сертификаты монтируются только для чтения. Работающий прокси TeamHub не
# перезапускается и не изменяется.
#
#   .\deploy\nginx\test-config.ps1
#   .\deploy\nginx\test-config.ps1 -TeamHubPath C:\Users\me\Projects\team-int-hub
#
# Код возврата ненулевой, если `nginx -t` не прошёл.

param(
    [string]$TeamHubPath = 'C:\Users\baronkorf\Projects\team-int-hub',
    [string]$TlsRoot = (Join-Path $env:LOCALAPPDATA 'TeamHubTLS'),
    [switch]$KeepTemp
)

$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$vaneConf = Join-Path $here 'vane.home.arpa.conf'
$teamhubConf = Join-Path $TeamHubPath 'frontend\nginx.win-https.conf'

foreach ($p in @($vaneConf, $teamhubConf)) {
    if (-not (Test-Path $p)) { throw "Config not found: $p" }
}

foreach ($f in @('vane.pem', 'vane-key.pem', 'teamhub.pem', 'teamhub-key.pem')) {
    $full = Join-Path $TlsRoot "server\$f"
    if (-not (Test-Path $full)) { throw "Certificate not found: $full" }
}

$temp = Join-Path ([System.IO.Path]::GetTempPath()) ("vane-nginx-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path (Join-Path $temp 'conf.d') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $temp 'logs') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $temp 'cache') -Force | Out-Null

try {
    # Основной конфиг: минимальный http-блок, как в образе nginx:alpine,
    # плюс каталог conf.d, куда кладутся оба конфига.
    $nginxConf = @'
worker_processes 1;
error_log /var/log/nginx/error.log warn;
pid /var/run/nginx.pid;

events { worker_connections 64; }

http {
    include       /etc/nginx/mime.types;
    default_type  application/octet-stream;
    access_log    /var/log/nginx/access.log;

    client_body_temp_path /tmp/cache/client;
    proxy_temp_path       /tmp/cache/proxy;
    fastcgi_temp_path     /tmp/cache/fastcgi;
    uwsgi_temp_path       /tmp/cache/uwsgi;
    scgi_temp_path        /tmp/cache/scgi;

    include /etc/nginx/conf.d/*.conf;
}
'@

    [System.IO.File]::WriteAllText(
        (Join-Path $temp 'nginx.conf'),
        $nginxConf,
        [System.Text.UTF8Encoding]::new($false)
    )

    Copy-Item $teamhubConf (Join-Path $temp 'conf.d\10-teamhub.conf') -Force
    Copy-Item $vaneConf (Join-Path $temp 'conf.d\20-vane.conf') -Force

    # Подменяем только пути к TLS: конфиги рассчитаны на /etc/nginx/tls,
    # куда в рабочем контейнере монтируется каталог server.
    docker run --rm `
        -v "${temp}:/etc/nginx-test:ro" `
        -v "${TlsRoot}\server:/etc/nginx/tls:ro" `
        nginx:stable-alpine `
        sh -c 'cp -r /etc/nginx-test/* /etc/nginx/ && mkdir -p /tmp/cache && nginx -t'

    $ok = $LASTEXITCODE -eq 0

    if ($ok) {
        Write-Host ''
        Write-Host 'RESULT: nginx -t OK (TeamHub + Vane)'
    } else {
        Write-Host ''
        Write-Host 'RESULT: nginx -t FAILED'
    }

    exit $LASTEXITCODE
}
finally {
    if ($KeepTemp) {
        Write-Host "Temp kept: $temp"
    } else {
        Remove-Item -Recurse -Force $temp -ErrorAction SilentlyContinue
    }
}
