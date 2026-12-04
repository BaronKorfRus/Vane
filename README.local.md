# Vane (local fork) — Firecrawl fallback, diagnostics and Windows run script

Этот репозиторий — форк [ItzCrazyKns/Vane](https://github.com/ItzCrazyKns/Vane),
база — релиз `v1.12.2` (коммит `9e8d883768c43520464345fefe58654f5cee451b`).
Здесь живут доработки для локального развёртывания: фоллбек чтения страниц
через Firecrawl, диагностические скрипты, шаблон SearXNG и запуск на Windows.

Апстрим — отдельный remote. Ветка `vane-local` содержит только переносимый
код; ключи, история поиска, копии базы и TLS-файлы остаются локально и
в Git не попадают.

## Что добавлено поверх v1.12.2

| Файл | Что это |
|---|---|
| `src/lib/scraper-fallback.ts` | политика фоллбека, бюджет кредитов, клиент Firecrawl, формат лога |
| `src/lib/scraper.ts` | апстримный `Scraper` + локальная попытка с классификацией отказа и фоллбек |
| `src/app/api/debug/scrape/route.ts` | диагностический маршрут для одного URL |
| `tests/scraper-fallback.test.mjs` | юнит-тесты (`node:test`, 33 проверки, без сети) |
| `scripts/scrape-check.mjs` | ручной прогон по списку URL через `/api/debug/scrape` |
| `scripts/searx-check.mjs` | проверка SearXNG: число результатов и движки |
| `docker/searxng/settings.yml` | шаблон SearXNG без ключей (`api_key: ''`) |
| `run.ps1` | сборка образа и запуск контейнера на Windows |
| `Dockerfile` | сборка из текущего checkout, Chromium, ONNX на CPU, standalone совместим с builder |

## Запуск на Windows

```powershell
.\run.ps1                 # конфиг + образ + контейнер
.\run.ps1 -Rebuild        # принудительно пересобрать образ
.\run.ps1 -NoForce        # только конфиг и образ, контейнер не трогать
```

По умолчанию контейнер `vane`, порт `3300`, том `vane-data`, образ
`vane-firecrawl:1.12.2`. Для проверочной копии всё переопределяется:

```powershell
.\run.ps1 -Name vane-check -Volume vane-check-data -Port 3311 `
          -UploadsVolume vane-check-uploads -Image vane-check:1.12.2
```

Скрипт собирает `docker/searxng/settings.local.yml` из шаблона, подставляя
ключ Brave, и передаёт `FIRECRAWL_*` в контейнер через `-e`. Ключ в Git
не попадает.

### Порядок поиска ключей

```text
Brave:     $env:BRAVE_API_KEY     -> docker/searxng/settings.local.yml -> opencode.jsonc
Firecrawl: $env:FIRECRAWL_API_KEY -> firecrawl.local.env               -> opencode.jsonc
```

Без ключа Firecrawl фоллбек просто выключен — Vane работает локально.

## Сборка

Образ собирается из текущего checkout, а не из `git clone` внутри Docker:

```powershell
docker build -t vane-firecrawl:1.12.2 .
```

Что важно в `Dockerfile`:

- `ONNXRUNTIME_NODE_INSTALL_CUDA=skip` — установка `onnxruntime-node` иначе
  падает на скачивании отсутствующего CUDA-бинарника;
- `playwright` и `playwright-core` копируются из builder — `yarn add playwright`
  в runtime переустанавливает зависимости по диапазонам и подменяет версию
  Next, из-за чего `.next/standalone` перестаёт совпадать с `node_modules`;
- Chromium ставится через `playwright install --only-shell chromium`.

Обновление до новой версии Vane — слить upstream и пересобрать; набор
изменённых файлов остаётся тем же.

## Firecrawl: когда включается фоллбек

Сначала всегда идёт локальная попытка (Playwright + Readability). Firecrawl
вызывается, только если локально получилось плохо — первое сработавшее
условие задаёт `reason`:

| `reason` | Условие |
|---|---|
| `timeout` | `page.goto` бросил исключение |
| `http5xx` | статус ответа ≥ 500 |
| `http4xx` | статус ответа ≥ 400 |
| `thin` | чистого текста Readability меньше `FIRECRAWL_MIN_LOCAL_CHARS` |
| `antibot` | в тексте маркеры капчи / «enable javascript» / cloudflare |

Порог считается по `rawText` (текст после Readability), а не по готовому
`content`: в `content` уже добавлен заголовок `# title - url`.

### Бюджет кредитов

Учёт в кредитах (`creditsUsed` из ответа), а не в вызовах.

| Лимит | По умолчанию | Переменная |
|---|---|---|
| В день | 40 кредитов | `FIRECRAWL_DAILY_CREDITS` |
| В месяц | 950 кредитов | `FIRECRAWL_MONTHLY_CREDITS` |

Состояние — в `/home/vane/data/firecrawl-usage.json` (том `vane-data`).
Дневной счётчик сбрасывается по UTC-дате, месячный — при переходе в следующий
календарный месяц. Ответ `402` выставляет circuit breaker до конца периода.

Битый или недоступный файл учёта **не** выключает фоллбек (fail open).

### Приватные адреса

`isPrivateUrl()` отсекает `localhost`, `*.local`, `*.internal`, `*.lan`,
`127.0.0.0/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `::1`,
`fc00::/7`, `fe80::/10` и не-HTTP(S) схемы. Такие адреса наружу не уходят
при любых настройках.

### Лог

Одна строка на вызов:

```text
firecrawl fallback url=... reason=thin credits=1 ms=318 outcome=ok
firecrawl fallback url=... reason=http4xx ms=523 outcome=error detail=http403
```

`outcome`: `ok`, `used-local`, `error`, `skipped` (`disabled` / `no-key` /
`private` / бюджет исчерпан). `detail` у ошибок: `network`, `http<код>`,
`code:<CODE>`, `empty`, `quota`.

## Проверки

```powershell
# все юнит-тесты (фоллбек, импорт с iPhone, доступ, сертификаты команды)
yarn test

# типы и сборка
yarn build

# чтение страниц: локально против Firecrawl
docker exec vane node /home/vane/scrape-check.mjs
docker exec vane node /home/vane/scrape-check.mjs https://example.com

# импорт с iPhone: одноразовая отдача, лимиты, отказы
docker exec vane node /home/vane/intake-check.mjs

# SearXNG: число результатов и движки
docker exec vane node /home/vane/searx-check.mjs "Что такое Keenetic"

# расход кредитов
docker exec vane cat /home/vane/data/firecrawl-usage.json
```

## Импорт с iPhone и HTTPS

Коротко: вложение из «Фото»/«Диктофона» попадает в одноразовый черновик
`/drafts/<token>`, поиск сам не начинается. Подробности и порядок подключения
`https://vane.home.arpa` — в [`deploy/nginx/README.md`](deploy/nginx/README.md).

Что важно при разработке:

| Файл | Что делает |
|---|---|
| `src/app/api/intake/route.ts` | Приём одного M4A или до трёх PNG/JPEG |
| `src/app/api/intake/[token]/` | Одноразовая выдача черновика и файлов |
| `src/app/drafts/[token]/` | Страница черновика: превью, вопрос, «Отправить» |
| `src/lib/intake/` | Лимиты, распознавание типа, хранилище, доступ |
| `src/lib/net/local-access.ts` | Приватные адреса и локальный доступ |
| `src/lib/iphone/shortcut.ts` | Готовность подписанного `Vane.shortcut` |
| `src/components/Settings/Sections/IPhone.tsx` | Раздел «Настройки → iPhone» |

Переменные окружения контейнера:

| Переменная | Назначение |
|---|---|
| `VANE_PUBLIC_ORIGIN` | `https://vane.home.arpa` — адрес для команды и черновика |
| `VANE_SHORTCUT_DIR` | Каталог с подписанным `Vane.shortcut` |
| `VANE_INTAKE_ORIGINS` | Дополнительные разрешённые origin (необязательно) |

Без `VANE_PUBLIC_ORIGIN` раздел «iPhone» показывает инструкцию, а не кнопку:
команда без адреса сервера бессмысленна.

`run.ps1` передаёт эти три переменные из окружения хоста, если они заданы:

```powershell
$env:VANE_PUBLIC_ORIGIN = 'https://vane.home.arpa'
.\run.ps1
```

### Доступ к импорту

Импорт принимается только с доверенного LAN/VPN-адреса или из того же
origin. Запросы с публичного адреса и cross-origin запросы веб-страниц
отклоняются (`403`). Общего секрета нет: Shortcuts не умеет его хранить, а
адрес Vane доступен только из локальной сети и VPN.

`/api/debug/scrape` закрыт так же: он доступен только с приватного адреса
или по loopback, и дополнительно закрыт на Nginx-хосте Vane (`404`).

### Ограничения этапа 1

- Изображения пока не распознаются: вложение видно в черновике, но в поиск
  не уходит. Это этап 2.
- Аудио сохраняется в черновике и в IndexedDB, расшифровки ещё нет — этап 3.
- `Vane.shortcut` не лежит в репозитории: его подписывает Apple. Раздел
  «iPhone» честно показывает, что файла нет, вместо неподписанного черновика.

## Что остаётся вне репозитория

- `firecrawl.local.env`, `docker/searxng/settings.local.yml` — ключи;
- том `vane-data` (SQLite, `config.json`, учёт кредитов) и `/home/vane/uploads`;
- резервные копии (`backups/`), сертификаты и ключи TLS;
- подписанный `Vane.shortcut` и `data/intake/` — привязаны к развёртыванию.

Все эти пути перечислены в `.gitignore`.
