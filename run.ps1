param(
    [switch]$NoForce,
    [switch]$Rebuild,
    [string]$Name = 'vane',
    [string]$Volume = 'vane-data',
    [string]$Port = '3300',
    [string]$Image = 'vane-firecrawl:1.12.2',
    [string]$UploadsVolume = '',
    # Каталог с GGUF распознавания речи (Orca). Монтируется только для чтения;
    # без него Vane работает как обычно, а /api/transcribe отвечает 503.
    [string]$ModelsDir = (Join-Path $env:APPDATA 'orca\speech-models\parakeet-tdt-0.6b-v3-int8')
)

# Собирает runtime-конфиг SearXNG (с ключами), собирает образ Vane из текущего
# checkout и пересоздаёт контейнер.
#
#   .\run.ps1                              # конфиг + образ + контейнер
#   .\run.ps1 -Rebuild                     # принудительно пересобрать образ
#   .\run.ps1 -NoForce                     # только конфиг/образ, контейнер не трогать
#   .\run.ps1 -Name vane-test -Volume vane-test-data -Port 3301 -UploadsVolume vane-test-uploads
#
# Секреты ищутся здесь и никогда не коммитятся:
#   Brave key:   $env:BRAVE_API_KEY -> docker/searxng/settings.local.yml -> opencode.jsonc
#   Firecrawl:   $env:FIRECRAWL_API_KEY -> firecrawl.local.env -> opencode.jsonc

$ErrorActionPreference = 'Stop'

$here     = Split-Path -Parent $MyInvocation.MyCommand.Path
$template = Join-Path $here 'docker\searxng\settings.yml'
$local    = Join-Path $here 'docker\searxng\settings.local.yml'
$fcEnv    = Join-Path $here 'firecrawl.local.env'
$opencode = Join-Path $env:USERPROFILE '.config\opencode\opencode.jsonc'

if (-not (Test-Path $template)) { throw "Template not found: $template" }

function Get-SecretFromOpencode([string]$name) {
    if (-not (Test-Path $opencode)) { return '' }
    $m = Select-String -Path $opencode -Pattern ('"' + $name + '"\s*:\s*"([^"]+)"') |
         Select-Object -First 1
    if ($m) { return $m.Matches[0].Groups[1].Value }
    return ''
}

# --- Brave (SearXNG engine) -------------------------------------------------

function Get-BraveKey {
    if ($env:BRAVE_API_KEY) { return $env:BRAVE_API_KEY.Trim() }

    if (Test-Path $local) {
        $m = Select-String -Path $local -Pattern "api_key:\s*'([^']+)'" -ErrorAction SilentlyContinue |
             Select-Object -First 1
        if ($m) { return $m.Matches[0].Groups[1].Value }
    }

    return (Get-SecretFromOpencode 'BRAVE_API_KEY')
}

$brave = Get-BraveKey
if (-not $brave) {
    Write-Warning 'Brave API key not found: braveapi will stay disabled.'
}

$content = [System.IO.File]::ReadAllText($template, [System.Text.UTF8Encoding]::new($false))
$content = $content -replace "api_key: ''", "api_key: '$brave'"
# Пишем UTF-8 без BOM: PowerShell 5.1 Set-Content добавляет BOM и портит
# не-ASCII, после чего SearXNG падает с "unacceptable character".
[System.IO.File]::WriteAllText($local, $content, [System.Text.UTF8Encoding]::new($false))

Write-Host "SearXNG config: $local"

# --- Firecrawl (scraper fallback) -------------------------------------------

function Get-FirecrawlSettings {
    $settings = @{}

    if (Test-Path $fcEnv) {
        Get-Content $fcEnv | ForEach-Object {
            if ($_ -match '^\s*([A-Z_]+)\s*=\s*(.+?)\s*$') {
                $settings[$Matches[1]] = $Matches[2]
            }
        }
    }

    if ($env:FIRECRAWL_API_KEY) { $settings['FIRECRAWL_API_KEY'] = $env:FIRECRAWL_API_KEY.Trim() }

    if (-not $settings['FIRECRAWL_API_KEY']) {
        $fromCfg = Get-SecretFromOpencode 'FIRECRAWL_API_KEY'
        if ($fromCfg) { $settings['FIRECRAWL_API_KEY'] = $fromCfg }
    }

    return $settings
}

$fc = Get-FirecrawlSettings
if ($fc['FIRECRAWL_API_KEY']) {
    $k = $fc['FIRECRAWL_API_KEY']
    Write-Host ("Firecrawl key: {0}...{1}" -f $k.Substring(0,3), $k.Substring($k.Length - 4))
} else {
    Write-Warning 'Firecrawl key not found: fallback will be disabled (local scraping only).'
}

# --- Image ------------------------------------------------------------------

$imageExists = docker image inspect $Image 2>$null
if ($Rebuild -or -not $imageExists) {
    Write-Host "Building image $Image ..."
    docker build -t $Image $here
    if ($LASTEXITCODE -ne 0) { throw 'docker build failed' }
} else {
    Write-Host "Image $Image already present (use -Rebuild to rebuild)."
}

if ($NoForce) {
    Write-Host 'Container left untouched (-NoForce).'
    exit 0
}

# --- Container --------------------------------------------------------------

# Контейнера может ещё не быть (первый запуск) — это не ошибка. `docker rm -f`
# пишет в stderr, поэтому при $ErrorActionPreference='Stop' вызов оборачивается
# в собственный обработчик, иначе первый запуск падал бы на пустом месте.
$oldErrorAction = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
docker rm -f $Name 2>&1 | Out-Null
$ErrorActionPreference = $oldErrorAction

$runArgs = @(
    'run', '-d',
    # Порт только на loopback Windows-хоста: он нужен для отладки и проверок,
    # а снаружи Vane публикуется через Nginx. `0.0.0.0` выставил бы приложение
    # в LAN напрямую, минуя проверку доступа и TLS.
    '-p', "127.0.0.1:${Port}:3000",
    '-v', "${Volume}:/home/vane/data",
    '-v', "${local}:/etc/searxng/settings.yml:ro",
    '--name', $Name,
    '--restart', 'unless-stopped',
    # Next standalone биндится на $HOSTNAME (имя контейнера), из-за чего
    # 127.0.0.1:3000 внутри контейнера не отвечает. 0.0.0.0 — все интерфейсы.
    '-e', 'HOSTNAME=0.0.0.0'
)

# uploads лежит вне тома data. Для проверочной копии удобно смонтировать
# отдельный том, чтобы не трогать рабочие файлы.
if ($UploadsVolume) {
    $runArgs += @('-v', "${UploadsVolume}:/home/vane/uploads")
}

# Распознавание речи: каталог Orca с GGUF монтируется ТОЛЬКО на чтение.
# Если модели нет, монтирование пропускается — Vane стартует без неё, а
# /api/transcribe отвечает 503. Копировать модель в образ нельзя: это лишние
# 705 МиБ и вторая копия файла.
$gguf = Join-Path $ModelsDir 'parakeet-tdt-0.6b-v3-Q8_0.gguf'

if (Test-Path $gguf) {
    $resolvedModels = (Resolve-Path $ModelsDir).Path
    $runArgs += @('-v', "${resolvedModels}:/models:ro")
    $runArgs += @('-e', 'TRANSCRIBE_MODEL_PATH=/models/parakeet-tdt-0.6b-v3-Q8_0.gguf')
    Write-Host "Speech model: $gguf (read-only)"
} else {
    Write-Warning "Speech model not found: $gguf. Dictation will answer 503."
}

# Язык и число потоков — необязательные настройки. Пустой язык означает
# автоопределение (Parakeet v3 знает ru и uk).
foreach ($key in @('TRANSCRIBE_LANGUAGE', 'TRANSCRIBE_THREADS')) {
    $value = [Environment]::GetEnvironmentVariable($key)
    if ($value) { $runArgs += @('-e', "$key=$value") }
}

# Переменные цикла названы $key, а не $name: PowerShell не различает регистр,
# и `$name` затирал бы параметр `$Name` (имя контейнера) — из-за этого итоговые
# подсказки печатались с именем переменной окружения вместо имени контейнера.
foreach ($key in @(
    'FIRECRAWL_API_KEY',
    'FIRECRAWL_FALLBACK',
    'FIRECRAWL_DAILY_CREDITS',
    'FIRECRAWL_MONTHLY_CREDITS',
    'FIRECRAWL_MIN_LOCAL_CHARS',
    'FIRECRAWL_TIMEOUT_MS'
)) {
    if ($fc[$key]) { $runArgs += @('-e', "$key=$($fc[$key])") }
}

# Импорт с iPhone: адрес Vane и каталог подписанной команды. Без
# VANE_PUBLIC_ORIGIN раздел «Настройки → iPhone» показывает инструкцию, а не
# кнопку: команда без адреса сервера бессмысленна. Значения берутся из
# окружения хоста и в репозиторий не попадают.
foreach ($key in @(
    'VANE_PUBLIC_ORIGIN',
    'VANE_SHORTCUT_DIR',
    'VANE_INTAKE_ORIGINS'
)) {
    $value = [Environment]::GetEnvironmentVariable($key)
    if ($value) { $runArgs += @('-e', "$key=$value") }
}

$runArgs += $Image
docker @runArgs

Write-Host ''
Write-Host "Vane: http://localhost:$Port (container $Name)"
Write-Host 'Scrape check (local vs Firecrawl):'
Write-Host "  docker exec $Name node /home/vane/scrape-check.mjs"
Write-Host 'SearXNG check:'
Write-Host "  docker exec $Name node /home/vane/searx-check.mjs"
Write-Host 'Transcribe check:'
Write-Host "  docker exec $Name node /home/vane/transcribe-check.mjs"
Write-Host 'Usage (Firecrawl credits):'
Write-Host "  docker exec $Name cat /home/vane/data/firecrawl-usage.json"
