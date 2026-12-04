# Поднять TLS-стенд и проверить оба HTTPS-адреса.
#
# Состав:
#   - nginx:stable-alpine с конфигурацией TeamHub + Vane;
#   - два upstream-заглушки с именами `vane` и `frontend`;
#   - настоящие сертификаты из %LOCALAPPDATA%\TeamHubTLS\server.
#
# Ничего в рабочем контуре не меняется: стенд слушает 127.0.0.1 и живёт в
# собственной Docker-сети. Конфиги копируются в stand/conf.d перед запуском,
# чтобы стенд использовал ровно те файлы, что лежат в репозитории.
#
#   .\deploy\nginx\stand\run-stand.ps1            # поднять, проверить, погасить
#   .\deploy\nginx\stand\run-stand.ps1 -Keep      # оставить стенд запущенным
#
# Код возврата ненулевой, если проверка не прошла.

param(
    [string]$TeamHubPath = 'C:\Users\baronkorf\Projects\team-int-hub',
    [string]$TlsRoot = (Join-Path $env:LOCALAPPDATA 'TeamHubTLS'),
    [int]$Port = 8443,
    [int]$PortHttp = 8080,
    [switch]$Keep
)

$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$nginxDir = Split-Path -Parent $here

$teamhubConf = Join-Path $TeamHubPath 'frontend\nginx.win-https.conf'
$vaneConf = Join-Path $nginxDir 'vane.home.arpa.conf'
$confDir = Join-Path $here 'conf.d'

if (-not (Test-Path $teamhubConf)) { throw "TeamHub config not found: $teamhubConf" }
if (-not (Test-Path $vaneConf)) { throw "Vane config not found: $vaneConf" }

# Каталог стенда пересобирается каждый раз: в нём не должно быть следов
# прошлых запусков, иначе проверка может пройти по устаревшему конфигу.
if (Test-Path $confDir) { Remove-Item -Recurse -Force $confDir }
New-Item -ItemType Directory -Path $confDir -Force | Out-Null

Copy-Item $teamhubConf (Join-Path $confDir '10-teamhub.conf') -Force
Copy-Item $vaneConf (Join-Path $confDir '20-vane.conf') -Force

# В TeamHub-конфиге только один server_name (teamhub), а стенд проверяет и
# teamhub.home.arpa: добавляем имя в копию, оригинал не трогаем.
$teamhubCopy = Join-Path $confDir '10-teamhub.conf'
$text = [System.IO.File]::ReadAllText($teamhubCopy, [System.Text.UTF8Encoding]::new($false))
$text = $text.Replace(
    'server_name teamhub;',
    'server_name teamhub teamhub.home.arpa;'
)
[System.IO.File]::WriteAllText($teamhubCopy, $text, [System.Text.UTF8Encoding]::new($false))

# Конфиги ждут `vane:3000` и `frontend:3000` по DNS: имена совпадают с
# именами сервисов в docker-compose.yml стенда. Vane и `frontend` живут в
# разных сетях, как в утверждённой топологии (выделенная `vane-ingress`).
$env:TEAMHUB_TLS_DIR = $TlsRoot
$env:STAND_PORT = "$Port"
$env:STAND_PORT_HTTP = "$PortHttp"
$env:STAND_BIND = '127.0.0.1'

try {
    Write-Host "Starting stand on 127.0.0.1:$Port ..."
    # Прогресс compose идёт в stderr, а при $ErrorActionPreference='Stop'
    # PowerShell 5.1 считает любую строку stderr ошибкой.
    $oldErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    docker compose -f (Join-Path $here 'docker-compose.yml') up -d --force-recreate 2>&1 | Out-Null
    $upCode = $LASTEXITCODE
    $ErrorActionPreference = $oldErrorAction
    if ($upCode -ne 0) { throw 'docker compose up failed' }

    # Ждём готовности Nginx: контейнер стартует быстрее, чем поднимаются заглушки.
    # `docker inspect` по Health.Status здесь не используется: у образа нет
    # healthcheck, и шаблон падает с «map has no entry for key "Health"».
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        $logs = docker logs vane-stand-nginx 2>&1 | Out-String
        if ($logs -match 'ready for start up|start worker process') { $ready = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (-not $ready) {
        Write-Warning 'Nginx readiness not detected, running checks anyway.'
        docker logs vane-stand-nginx 2>&1 | Select-Object -Last 20 | Out-Host
    }

    Start-Sleep -Seconds 2

    Write-Host ''
    node (Join-Path $here 'stand-tls-check.mjs') `
        --host 127.0.0.1 --port $Port `
        --ca (Join-Path $TlsRoot 'ca\rootCA.pem')

    $exit = $LASTEXITCODE
}
finally {
    # `docker compose down` пишет прогресс в stderr; при $ErrorActionPreference='Stop'
    # PowerShell 5.1 превращает это в исключение и портит код возврата проверки.
    $oldErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if (-not $Keep) {
            docker compose -f (Join-Path $here 'docker-compose.yml') down --remove-orphans 2>&1 | Out-Null
            Remove-Item -Recurse -Force $confDir -ErrorAction SilentlyContinue
        } else {
            Write-Host ''
            Write-Host "Stand kept running: https://vane.home.arpa:$Port (Host: vane.home.arpa)"
            Write-Host 'Stop with: docker compose -f deploy\nginx\stand\docker-compose.yml down'
        }
    }
    finally {
        $ErrorActionPreference = $oldErrorAction
    }
}

exit $exit
