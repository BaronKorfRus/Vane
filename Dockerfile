# Vane (local fork) — образ с фоллбеком чтения страниц на Firecrawl.
#
# Отличия от апстримного Dockerfile (v1.12.2):
#   1. Сборка идёт из текущего checkout, а не из git clone: Docker собирает
#      ровно тот коммит, который лежит в репозитории.
#   2. В исходниках уже есть src/lib/scraper.ts (локальное чтение + фоллбек)
#      и src/lib/scraper-fallback.ts (политика, бюджет кредитов, клиент).
#   3. ONNXRUNTIME_NODE_INSTALL_CUDA=skip — иначе установка onnxruntime-node
#      падает на скачивании CUDA-бинарника, которого нет в релизе.
#   4. Playwright копируется из builder: `yarn add playwright` в runtime
#      переустанавливает зависимости по диапазонам и подменяет версию Next,
#      из-за чего .next/standalone перестаёт совпадать с node_modules.
#
# Обновление базы: слить upstream в ветку и пересобрать.

FROM node:24.5.0-slim AS builder

RUN apt-get update && apt-get install -y python3 python3-pip sqlite3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /home/vane

# GPU не нужен: эмбеддинги (all-MiniLM-L6-v2) считаются на CPU.
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip

COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile --network-timeout 600000

COPY tsconfig.json next.config.mjs next-env.d.ts postcss.config.js \
     drizzle.config.ts tailwind.config.ts ./
COPY src ./src
COPY public ./public
COPY drizzle ./drizzle

RUN mkdir -p /home/vane/data
RUN yarn build


FROM node:24.5.0-slim

RUN apt-get update && apt-get install -y \
    python3-dev python3-babel python3-venv python-is-python3 \
    uwsgi uwsgi-plugin-python3 \
    git build-essential libxslt-dev zlib1g-dev libffi-dev libssl-dev \
    curl sudo \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /home/vane

# Playwright и SearXNG ставятся ДО копирования сборки приложения: их установка
# занимает минуты, а сборка меняется на каждой правке. Иначе каждая пересборка
# заново скачивала бы Chromium и зависимости apt.
#
# Версия Playwright ровно та, что в lock-файле и в builder (см. шапку файла).
COPY --from=builder /home/vane/node_modules/playwright ./node_modules/playwright
COPY --from=builder /home/vane/node_modules/playwright-core ./node_modules/playwright-core
RUN node node_modules/playwright/cli.js install --with-deps --only-shell chromium

RUN useradd --shell /bin/bash --system \
    --home-dir "/usr/local/searxng" \
    --comment 'Privacy-respecting metasearch engine' \
    searxng

RUN mkdir "/usr/local/searxng"
RUN mkdir -p /etc/searxng
RUN chown -R "searxng:searxng" "/usr/local/searxng"

# Шаблон из docker/searxng (а не из searxng/): каталог searxng/ в апстриме
# исключён через .gitignore, новые файлы туда не попадут в репозиторий.
COPY docker/searxng/settings.yml /etc/searxng/settings.yml
COPY searxng/limiter.toml /etc/searxng/limiter.toml
COPY searxng/uwsgi.ini /etc/searxng/uwsgi.ini
RUN chown -R searxng:searxng /etc/searxng

USER searxng

RUN git clone "https://github.com/searxng/searxng" \
                   "/usr/local/searxng/searxng-src"

RUN python3 -m venv "/usr/local/searxng/searx-pyenv"
RUN "/usr/local/searxng/searx-pyenv/bin/pip" install --upgrade pip setuptools wheel pyyaml msgspec typing_extensions
RUN cd "/usr/local/searxng/searxng-src" && \
    "/usr/local/searxng/searx-pyenv/bin/pip" install --use-pep517 --no-build-isolation -e .

USER root

WORKDIR /home/vane

# Ниже — только то, что зависит от текущего коммита.
COPY --from=builder /home/vane/public ./public
COPY --from=builder /home/vane/.next/static ./public/_next/static
COPY --from=builder /home/vane/.next/standalone ./
COPY --from=builder /home/vane/data ./data
COPY drizzle ./drizzle

RUN mkdir /home/vane/uploads

COPY entrypoint.sh ./entrypoint.sh
RUN chmod +x ./entrypoint.sh
RUN sed -i 's/\r$//' ./entrypoint.sh || true

# Диагностика чтения страниц: в standalone нет src/, поэтому проверка ходит
# в собранный /api/debug/scrape, а не импортирует модуль.
COPY scripts/scrape-check.mjs ./scrape-check.mjs
COPY scripts/searx-check.mjs ./searx-check.mjs
# Проверка входного импорта: одноразовая отдача, лимиты, отказы.
COPY scripts/intake-check.mjs ./intake-check.mjs
# Проверка приёма изображений: отказ до провайдера, лимиты, статусы.
COPY scripts/vision-check.mjs ./vision-check.mjs
# Проверка настоящего распознавания на синтетических картинках.
COPY scripts/vision-real-check.mjs ./vision-real-check.mjs
# Сквозной /api/chat со скриншотом и чтение расшифровки из истории (этот
# маршрут нельзя импортировать в проверках на хосте: нативный SQLite).
COPY scripts/chat-vision-check.mjs ./chat-vision-check.mjs
# Проверка распознавания речи: PCM, лимиты, занятость и реальный GGUF.
COPY scripts/transcribe-check.mjs ./transcribe-check.mjs

RUN echo "searxng ALL=(ALL) NOPASSWD: ALL" >> /etc/sudoers

EXPOSE 3000 8080

ENV SEARXNG_API_URL=http://localhost:8080

CMD ["/home/vane/entrypoint.sh"]
