# ── Стадия 1: сборка Android-приложения ТСД (static/tsd/sglmark-tsd.apk) ──
# JDK, Node.js и .toolcache остаются только в этом промежуточном слое
# и не попадают в финальный рабочий образ.
FROM python:3.11-slim AS apk-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl default-jdk-headless nodejs npm openssl zlib1g \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# Прогрев кэша инструментов сборки (aapt2, d8, apk_sign_ts, esbuild) —
# Docker кэширует этот слой и не пересобирает его при правках интерфейса.
COPY tools/__init__.py tools/build_tsd_apk.py tools/build_static.py tools/
COPY tsd-android/build-support/ tsd-android/build-support/
RUN PYTHONPATH=/build python3 -c "import tools.build_tsd_apk as b; b.tools()" \
 && npm install -g esbuild --silent

COPY app/__init__.py app/
COPY app/core/__init__.py app/core/withdraw_rules.py app/core/marking_rules.py app/core/
COPY tsd-android/ tsd-android/
COPY static/ static/

# Сначала сборка APK (обновляет правила в tsd.js), затем минификация CSS/JS через esbuild и генерация .gz
RUN python3 tools/build_tsd_apk.py && python3 tools/build_static.py

# ── Стадия 2: рабочий образ SglMark ──
FROM python:3.11-slim

# ghostscript — нужен для генерации DataMatrix (treepoem/BWIPP),
# см. app/services/dm_bitmap.py.
# fonts-liberation/fonts-dejavu-core/fonts-dejavu-extra (DejaVu Sans Condensed — мелкий текст) — шрифты для текстовых полей этикетки
# (метрически совместимы с Arial/Times/Courier). Без них текст на этикетках
# печатается пустым: проект писался под Windows, где Arial и т.п. берутся
# из системных шрифтов автоматически, а в контейнере таких шрифтов нет —
# см. _load_text_font в app/services/dm_bitmap.py.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl ghostscript fonts-liberation fonts-dejavu-core fonts-dejavu-extra && rm -rf /var/lib/apt/lists/*

# Настоящие шрифты Microsoft (Arial, Times New Roman, Courier New, Verdana) —
# пакет ttf-mscorefonts-installer (contrib). При сборке он скачивает шрифты
# с SourceForge; лицензия Microsoft Core Fonts EULA разрешает бесплатное
# использование. Arial размечен вручную под мелкий кегль — с ним текст 4 пт
# печатается тем же шрифтом, что в редакторе. Нет интернета — сборка не
# падает, печать идёт Liberation/DejaVu.
RUN (sed -i 's/^Components: main$/Components: main contrib/' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true) \
 && (sed -i 's/ main$/ main contrib/' /etc/apt/sources.list 2>/dev/null || true) \
 && echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections \
 && apt-get update \
 && (DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ttf-mscorefonts-installer \
     || echo "ВНИМАНИЕ: шрифты Microsoft не установлены — печать шрифтами Liberation/DejaVu") \
 && rm -rf /var/lib/apt/lists/*

# Свои шрифты (.ttf из папки fonts/ рядом с Dockerfile) — например, arial.ttf,
# arialbd.ttf, ariali.ttf, arialbi.ttf, если сервер собирается без интернета.
COPY fonts/ /usr/share/fonts/truetype/custom/

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY main.py serve.py ./
COPY app/ app/
COPY static/ static/
COPY --from=apk-builder /build/static/css/app.min.css /app/static/css/app.min.css
COPY --from=apk-builder /build/static/css/app.min.css.gz /app/static/css/app.min.css.gz
COPY --from=apk-builder /build/static/css/icons.min.css /app/static/css/icons.min.css
COPY --from=apk-builder /build/static/css/icons.min.css.gz /app/static/css/icons.min.css.gz
COPY --from=apk-builder /build/static/js/app-core.min.js /app/static/js/app-core.min.js
COPY --from=apk-builder /build/static/js/app-core.min.js.gz /app/static/js/app-core.min.js.gz
COPY --from=apk-builder /build/static/js/app-ui.min.js /app/static/js/app-ui.min.js
COPY --from=apk-builder /build/static/js/app-ui.min.js.gz /app/static/js/app-ui.min.js.gz
COPY --from=apk-builder /build/static/index.html /app/static/index.html
COPY --from=apk-builder /build/static/build-stamp.json /app/static/build-stamp.json
COPY --from=apk-builder /build/static/tsd/index.html /app/static/tsd/index.html
COPY --from=apk-builder /build/static/tsd/tsd.min.css /app/static/tsd/tsd.min.css
COPY --from=apk-builder /build/static/tsd/tsd.min.css.gz /app/static/tsd/tsd.min.css.gz
COPY --from=apk-builder /build/static/tsd/tsd.min.js /app/static/tsd/tsd.min.js
COPY --from=apk-builder /build/static/tsd/tsd.min.js.gz /app/static/tsd/tsd.min.js.gz
COPY --from=apk-builder /build/static/tsd/tsd.css.gz /app/static/tsd/tsd.css.gz
COPY --from=apk-builder /build/static/tsd/tsd.js.gz /app/static/tsd/tsd.js.gz
COPY --from=apk-builder /build/static/tsd/zxw-bin.js.gz /app/static/tsd/zxw-bin.js.gz
COPY --from=apk-builder /build/static/tsd/zxw.js.gz /app/static/tsd/zxw.js.gz
COPY --from=apk-builder /build/static/tsd/zxing.min.js.gz /app/static/tsd/zxing.min.js.gz
COPY --from=apk-builder /build/static/tsd/sglmark-tsd.apk /app/static/tsd/sglmark-tsd.apk
COPY --from=apk-builder /build/static/tsd/apk-version.txt /app/static/tsd/apk-version.txt
COPY --from=apk-builder /build/static/tsd/tsd.js /app/static/tsd/tsd.js
COPY tools/ tools/

RUN mkdir -p data

EXPOSE 8000

# Проверка через /api/health (см. main.py): контейнер считается
# нездоровым, если приложение поднялось, но печатать не может —
# нет шрифтов или ghostscript. start-period даёт время на старт.
HEALTHCHECK --interval=60s --timeout=10s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8000/api/health || exit 1

# serve.py — uvicorn с числом рабочих процессов WORKERS (docker-compose.yml).
ENV PORT=8000
CMD ["python", "serve.py"]
