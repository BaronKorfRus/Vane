# Vane через HTTPS TeamHub: `https://vane.home.arpa`

Набор файлов для подключения Vane к действующему Nginx TeamHub. Ничего не
применяется автоматически: рабочая конфигурация TeamHub живёт в отдельном
репозитории `team-int-hub`, и правки там нужно делать осознанно.

| Файл | Назначение |
|---|---|
| `vane.home.arpa.conf` | Виртуальный хост Vane: TLS, лимит тела, проксирование |
| `issue-cert.ps1` / `issue-cert.sh` | Выпуск сертификата через CA TeamHub |
| `check-cert.ps1` / `check-cert.sh` | Проверка срока, SAN, цепочки и ключа |
| `test-config.ps1` | `nginx -t` на собранной конфигурации «TeamHub + Vane» |
| `stand/run-stand.ps1` | Изолированный стенд: полный HTTPS-прогон обоих адресов |
| `stand/stand-tls-check.mjs` | Проверки стенда: цепочка, имя, прокси, лимиты, поток |

## Что уже проверено

- Сертификат `vane.home.arpa` выпущен через CA TeamHub (mkcert-корень),
  SAN содержит только `DNS:vane.home.arpa`, цепочка сходится, ключ
  соответствует сертификату, срок — до марта 2029.
- `nginx -t` на собранной конфигурации «TeamHub + Vane» проходит.
- `docker build` этапа 1 собирается, образ `vane-stage1:1.12.2` проходит
  функциональную проверку импорта (`scripts/intake-check.mjs`, 21 проверка).
- Изолированный стенд (`stand/run-stand.ps1`, 11 проверок) подтверждает:
  HTTPS и цепочка для `vane.home.arpa` и `teamhub`, проксирование в свой
  upstream, `404` на `/api/debug/` до приложения, небуферизованный поток,
  приём 9 МиБ и `413` на 12 МиБ.

Не проверено (нужен физический iPhone): установка `Vane.shortcut` и
передача файла из «Фото»/«Диктофона».

## Порядок подключения

### 1. Сертификат

```powershell
.\deploy\nginx\issue-cert.ps1
.\deploy\nginx\check-cert.ps1
```

Сертификат, ключ и цепочка появятся в `%LOCALAPPDATA%\TeamHubTLS\server\`.
Контейнер TeamHub уже монтирует этот каталог как `/etc/nginx/tls`, поэтому
достаточно, чтобы в нём оказались `vane.pem` и `vane-key.pem` — менять
`docker-compose.win-https.yml` не требуется.

Если сертификат перевыпускается, Nginx нужно перечитать:
`docker exec team-int-hub-teamhub-https-1 nginx -s reload`. Это действие
прерывает текущие соединения на доли секунды; выполнять осознанно.

### 2. Общая Docker-сеть

Vane должен быть виден Nginx по имени `vane:3000`. Сейчас контейнер `vane`
работает в сети `bridge`, а Nginx TeamHub — в `team-int-hub_app_network`.
Нужно подключить Vane к сети TeamHub (или создать отдельную сеть только для
прокси и Vane, как требует спецификация):

```powershell
docker network connect team-int-hub_app_network vane
```

Проверка:

```powershell
docker exec team-int-hub-teamhub-https-1 getent hosts vane
```

Порт 3000 при этом остаётся опубликованным только на loopback
(`run.ps1` делает `-p 3300:3000`). Проверить, что наружу он не выставлен:

```powershell
docker port vane
```

Ожидаемый вывод — привязка к `127.0.0.1`, а не `0.0.0.0`.

### 3. Виртуальный хост

Контейнер TeamHub монтирует **один** файл как
`/etc/nginx/conf.d/default.conf`, поэтому новый файл в `conf.d` не подхватится.
Два варианта:

**А. Вставить блок в `frontend/nginx.win-https.conf`** (минимальные изменения).

Взять из `vane.home.arpa.conf`:

- `map $http_upgrade $vane_connection_upgrade { ... }` — на верхнем уровне,
  рядом с существующей картой `teamhub_connection_upgrade`;
- блок `server { listen 80; server_name vane.home.arpa; return 308 ... }`;
- блок `server { listen 443 ssl; server_name vane.home.arpa; ... }`.

Затем:

```powershell
cd C:\Users\baronkorf\Projects\team-int-hub
docker exec team-int-hub-teamhub-https-1 nginx -t
```

и только после успешной проверки — `nginx -s reload`.

**Б. Отдельный файл в `conf.d`.** Потребует монтировать каталог вместо файла
в `docker-compose.win-https.yml`: правка `volumes` у сервиса `teamhub-https`.
Файл `vane.home.arpa.conf` самодостаточен, включая свою карту Upgrade.

### 4. DNS

В Keenetic добавить запись `vane.home.arpa` → `192.168.1.63`
(адрес BaronMiniPC). Через VPN клиент должен получать тот же ответ и иметь
маршрут к этому адресу.

Проверка:

```powershell
Resolve-DnsName vane.home.arpa
```

### 5. Проверка

```powershell
.\deploy\nginx\test-config.ps1     # без применения, только nginx -t
```

После применения — из LAN и через VPN:

```powershell
curl.exe -v --cacert "$env:LOCALAPPDATA\TeamHubTLS\ca\rootCA.pem" https://vane.home.arpa/
curl.exe -I --cacert "$env:LOCALAPPDATA\TeamHubTLS\ca\rootCA.pem" https://teamhub.home.arpa/
```

Оба адреса должны отвечать `200`/`3xx` без предупреждений о сертификате.
TeamHub при этом обязан открываться как раньше: его блок в конфигурации не
меняется.

## Переменные окружения Vane

Раздел «Настройки → iPhone» показывает адрес и кнопку скачивания команды.
Он читает два значения у контейнера:

| Переменная | Назначение |
|---|---|
| `VANE_PUBLIC_ORIGIN` | Публичный адрес, например `https://vane.home.arpa` |
| `VANE_SHORTCUT_DIR` | Каталог с подписанным `Vane.shortcut` (по умолчанию `$DATA_DIR/data/shortcuts`) |
| `VANE_INTAKE_ORIGINS` | Дополнительные разрешённые origin через запятую (необязательно) |

Пример запуска:

```powershell
.\run.ps1 -Image vane-stage1:1.12.2 -Name vane-check -Volume vane-check-data `
          -Port 3311 -UploadsVolume vane-check-uploads
docker network connect team-int-hub_app_network vane-check
```

Значения `VANE_*` передаются через `-e`; `run.ps1` их пока не пробрасывает,
поэтому для постоянного контура их нужно добавить в `run.ps1` рядом с
`FIRECRAWL_*` (это отдельная правка, здесь не делается, чтобы не менять
поведение рабочего запуска).

## Почему `Vane.shortcut` не лежит в репозитории

iOS устанавливает только подписанный командный файл. Подпись выдаёт Apple
через связку ключей на Apple-машине (`Shortcuts → File → Export`). Файл
содержит адрес конкретного сервера, поэтому он относится к развёртыванию, а
не к исходникам.

Маршрут `/api/iphone/shortcut` отдаёт файл только если он действительно
подписан: подписанный экспорт Apple — контейнер Apple Encrypted Archive,
начинающийся с `AEA1`. Неподписанный plist отклоняется с объяснением, а
раздел показывает причину и не предлагает скачать нерабочий файл.

### Как изготовить файл (нужен Mac)

1. Открыть «Команды» на Mac, создать новую команду.
2. Включить «Показывать в меню “Поделиться”» и типы входа:
   изображения, файлы (M4A приходит как файл).
3. Действия:
   - «Получить содержимое URL»: `POST https://vane.home.arpa/api/intake`,
     тело — файл из входа, `Content-Type` — тип входа;
   - «Получить значение из словаря»: `draftPath`;
   - «Открыть URL»: `https://vane.home.arpa` + `draftPath`.
4. «Файл → Экспортировать файл…», имя `Vane.shortcut`.
5. Положить файл на сервер:

```powershell
docker exec vane mkdir -p /home/vane/data/shortcuts
docker cp .\Vane.shortcut vane:/home/vane/data/shortcuts/Vane.shortcut
```

(Путь по умолчанию — `$DATA_DIR/data/shortcuts`; если `VANE_SHORTCUT_DIR`
задан, используйте его.)

6. Установить `VANE_PUBLIC_ORIGIN=https://vane.home.arpa` и перезапустить
   контейнер. Раздел «iPhone» покажет кнопку скачивания.

Установку из файла и передачу вложения проверяет только iPhone: в
автоматических тестах это не воспроизводится.
