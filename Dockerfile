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

# --- Смысловой поиск по истории: локальные веса E5 ---
# Ставится до копирования приложения: веса меняются редко, а сборка — часто.
# Ревизия и контрольные суммы закреплены в src/lib/history-index/models.lock.json.
RUN mkdir -p /opt/vane-models/e5/onnx \
    && curl -fL --retry 3 --max-time 900 -o /opt/vane-models/e5/config.json \
       https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/config.json \
    && curl -fL --retry 3 --max-time 900 -o /opt/vane-models/e5/tokenizer.json \
       https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/tokenizer.json \
    && curl -fL --retry 3 --max-time 900 -o /opt/vane-models/e5/tokenizer_config.json \
       https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/tokenizer_config.json \
    && curl -fL --retry 3 --max-time 900 -o /opt/vane-models/e5/special_tokens_map.json \
       https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/special_tokens_map.json \
    && curl -fL --retry 3 --max-time 1800 -o /opt/vane-models/e5/onnx/model_quantized.onnx \
       https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx/model_quantized.onnx \
    && echo "cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1  /opt/vane-models/e5/config.json" | sha256sum -c - \
    && echo "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39  /opt/vane-models/e5/tokenizer.json" | sha256sum -c - \
    && echo "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b  /opt/vane-models/e5/tokenizer_config.json" | sha256sum -c - \
    && echo "d05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7  /opt/vane-models/e5/special_tokens_map.json" | sha256sum -c - \
    && echo "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193  /opt/vane-models/e5/onnx/model_quantized.onnx" | sha256sum -c -

ENV HISTORY_INDEX_MODEL_DIR=/opt/vane-models

# --- Локальная озвучка: Silero v5 CIS base + RUAccent ---
# Ставится ДО копирования приложения: torch и веса меняются редко, а сборка
# приложения — на каждой правке. Сеть нужна только здесь; в рантайме веса
# берутся из образа и внешние сервисы не вызываются.
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_DEFAULT_TIMEOUT=60 \
    HF_HUB_DISABLE_TELEMETRY=1

RUN python3 -m venv /opt/tts-venv

COPY tts/requirements.lock /opt/tts-requirements.lock
RUN /opt/tts-venv/bin/pip install --no-cache-dir \
    --extra-index-url https://download.pytorch.org/whl/cpu \
    -r /opt/tts-requirements.lock

COPY tts/worker.py tts/ru_numbers.py tts/ru_terms.py tts/models.lock.json /opt/tts/
RUN mkdir -p /opt/tts/models /opt/tts/ruaccent /opt/tts/hf \
    && curl -fL --retry 3 --max-time 900 \
       -o /opt/tts/models/v5_cis_base_nostress.pt \
       https://models.silero.ai/models/tts/ru/v5_cis_base_nostress.pt \
    && echo "0405777e332906f0644e08a680f7cfdc2137ea864090079c1fdd30a43c1b8761  /opt/tts/models/v5_cis_base_nostress.pt" | sha256sum -c -

# Подготовка RUAccent с конечным таймаутом: загрузка весов не должна подвесить
# сборку. Дальше образ работает офлайн (HF_HUB_OFFLINE).
ENV TTS_MODEL=/opt/tts/models/v5_cis_base_nostress.pt \
    TTS_MODEL_SHA256=0405777e332906f0644e08a680f7cfdc2137ea864090079c1fdd30a43c1b8761 \
    RUACCENT_WORKDIR=/opt/tts/ruaccent \
    HF_HOME=/opt/tts/hf \
    TTS_TMP_DIR=/tmp/vane-tts \
    TTS_PYTHON=/opt/tts-venv/bin/python

RUN TTS_PREPARE=1 timeout -k 30 900 /opt/tts-venv/bin/python /opt/tts/worker.py

ENV HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1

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
# Проверка локальной озвучки: WAV, лимиты, омографы и офлайн-синтез.
COPY scripts/tts-check.mjs ./tts-check.mjs
# Проверка недавних чатов и гибридного поиска по истории.
COPY scripts/history-check.mjs ./history-check.mjs
# Проверка старых записей за пределами лимитов этапа 5.
COPY scripts/history-large-check.mjs ./history-large-check.mjs

RUN echo "searxng ALL=(ALL) NOPASSWD: ALL" >> /etc/sudoers

EXPOSE 3000 8080

ENV SEARXNG_API_URL=http://localhost:8080

CMD ["/home/vane/entrypoint.sh"]
