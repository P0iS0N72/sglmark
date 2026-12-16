#!/usr/bin/env bash
set -euo pipefail

# Автономный установщик SglMark для работы внутри локальной сети (LAN)
# Использование:
#   Установка:     curl -fsSL https://raw.githubusercontent.com/P0iS0N72/sglmark/main/install.sh | sudo bash
#   Обновление:    curl -fsSL https://raw.githubusercontent.com/P0iS0N72/sglmark/main/install.sh | sudo bash -s -- --update
#   Удаление:      curl -fsSL https://raw.githubusercontent.com/P0iS0N72/sglmark/main/install.sh | sudo bash -s -- --uninstall
#   Полное удал.:  curl -fsSL https://raw.githubusercontent.com/P0iS0N72/sglmark/main/install.sh | sudo bash -s -- --purge

REPO="P0iS0N72/sglmark"
BRANCH="${SGLMARK_BRANCH:-main}"
INSTALL_DIR="${SGLMARK_DIR:-/opt/sglmark}"
ARCHIVE_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
HEALTH_URL="http://127.0.0.1:8000/api/health"
COMPOSE_FALLBACK_VER="v2.32.4"
TMP_DIR=""
COMPOSE_CMD=()

cleanup() {
  if [[ -n "${TMP_DIR}" && -d "${TMP_DIR}" ]]; then
    rm -rf -- "${TMP_DIR}"
  fi
}
trap cleanup EXIT

log()  { printf '\n\033[1;34m[SglMark]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[OK]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[Внимание]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[Ошибка]\033[0m %s\n' "$*" >&2; exit 1; }

require_root() {
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
    die "Запустите команду с правами администратора (через sudo): curl -fsSL https://raw.githubusercontent.com/${REPO}/${BRANCH}/install.sh | sudo bash"
  fi
}

pkg_install() {
  if command -v apt-get >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq || true
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@"
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y -q "$@"
  elif command -v yum >/dev/null 2>&1; then
    yum install -y -q "$@"
  else
    return 1
  fi
}

ensure_deps() {
  local missing=()
  command -v curl >/dev/null 2>&1 || missing+=(curl)
  command -v tar  >/dev/null 2>&1 || missing+=(tar)
  command -v gzip >/dev/null 2>&1 || missing+=(gzip)
  if [[ ${#missing[@]} -gt 0 ]]; then
    log "Устанавливаю базовые утилиты: ${missing[*]}..."
    pkg_install "${missing[@]}" ca-certificates || die "Не удалось установить: ${missing[*]}"
  fi
}

detect_compose() {
  if docker compose version >/dev/null 2>&1; then
    COMPOSE_CMD=(docker compose)
    return 0
  fi
  if [[ -x /usr/local/bin/docker-compose ]] && /usr/local/bin/docker-compose version >/dev/null 2>&1; then
    COMPOSE_CMD=(/usr/local/bin/docker-compose)
    return 0
  fi
  if command -v docker-compose >/dev/null 2>&1 && docker-compose version --short 2>/dev/null | grep -qE '^v?2\.'; then
    COMPOSE_CMD=(docker-compose)
    return 0
  fi
  return 1
}

install_compose_v2() {
  log "Устанавливаю Docker Compose v2..."
  pkg_install docker-compose-plugin >/dev/null 2>&1 || true
  if detect_compose; then
    ok "Docker Compose готов (${COMPOSE_CMD[*]})"
    return 0
  fi

  local raw_arch arch
  raw_arch="$(uname -m)"
  case "${raw_arch}" in
    x86_64|amd64)  arch="x86_64" ;;
    aarch64|arm64) arch="aarch64" ;;
    armv7l|armv7)  arch="armv7" ;;
    *) die "Неподдерживаемая архитектура для Docker Compose: ${raw_arch}" ;;
  esac

  local url_latest="https://github.com/docker/compose/releases/latest/download/docker-compose-linux-${arch}"
  local url_pinned="https://github.com/docker/compose/releases/download/${COMPOSE_FALLBACK_VER}/docker-compose-linux-${arch}"
  local bin_path="/usr/local/bin/docker-compose"
  TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
  local tmp_bin="${TMP_DIR}/docker-compose"

  if ! curl -fsSL "${url_latest}" -o "${tmp_bin}"; then
    warn "Не удалось скачать /latest/ Compose, пробую версию ${COMPOSE_FALLBACK_VER}..."
    curl -fsSL "${url_pinned}" -o "${tmp_bin}" || die "Не удалось скачать Docker Compose v2 с GitHub"
  fi

  install -m 0755 "${tmp_bin}" "${bin_path}"
  local plugin_dir
  for plugin_dir in /usr/local/lib/docker/cli-plugins /usr/libexec/docker/cli-plugins /usr/lib/docker/cli-plugins; do
    mkdir -p "${plugin_dir}"
    ln -sf "${bin_path}" "${plugin_dir}/docker-compose"
  done

  detect_compose || die "Docker Compose v2 установлен, но не запускается"
  ok "Docker Compose v2 установлен (${COMPOSE_CMD[*]})"
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    log "Docker не найден — устанавливаю Docker Engine..."
    TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
    curl -fsSL https://get.docker.com -o "${TMP_DIR}/get-docker.sh"
    sh "${TMP_DIR}/get-docker.sh"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl enable --now docker >/dev/null 2>&1 || true
    fi
    if [[ -n "${SUDO_USER:-}" && "${SUDO_USER}" != "root" ]]; then
      usermod -aG docker "${SUDO_USER}" >/dev/null 2>&1 || true
    fi
  fi

  if ! docker info >/dev/null 2>&1; then
    if command -v systemctl >/dev/null 2>&1; then
      systemctl start docker >/dev/null 2>&1 || true
    fi
    if command -v service >/dev/null 2>&1; then
      service docker start >/dev/null 2>&1 || true
    fi
    docker info >/dev/null 2>&1 || die "Служба Docker не запущена. Проверьте: systemctl status docker"
  fi

  detect_compose || install_compose_v2
}

download_and_extract() {
  log "Загружаю SglMark (${BRANCH}) с GitHub..."
  TMP_DIR="${TMP_DIR:-$(mktemp -d)}"
  local tgz="${TMP_DIR}/sglmark.tar.gz"
  curl -fsSL "${ARCHIVE_URL}" -o "${tgz}"
  tar -tzf "${tgz}" >/dev/null || die "Скачанный архив повреждён: ${ARCHIVE_URL}"
  mkdir -p "${INSTALL_DIR}"
  tar -xzf "${tgz}" -C "${INSTALL_DIR}" --strip-components=1
  if [[ -f "${INSTALL_DIR}/tsd-android/signing/sglmark-tsd.cert.pem" && ! -f "${INSTALL_DIR}/tsd-android/signing/sglmark-tsd.key.pem" ]]; then
    rm -f "${INSTALL_DIR}/tsd-android/signing/sglmark-tsd.cert.pem"
  fi
  chmod +x "${INSTALL_DIR}/install.sh" 2>/dev/null || true
  ok "Файлы распакованы в ${INSTALL_DIR}"
}

gen_password() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 16
  else
    set +o pipefail
    tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24
    echo
  fi
}

ensure_env() {
  local env_file="${INSTALL_DIR}/.env"
  if [[ -f "${env_file}" ]]; then
    ok "Сохранён существующий файл настроек ${env_file}"
    return
  fi

  local pg_pass="${PG_PASSWORD:-$(gen_password)}"
  local workers="${WORKERS:-}"
  if [[ -z "${workers}" ]]; then
    local cpus=2
    if command -v nproc >/dev/null 2>&1; then
      cpus="$(nproc || echo 2)"
    fi
    if (( cpus >= 6 )); then
      workers=4
    elif (( cpus >= 3 )); then
      workers=3
    else
      workers=2
    fi
  fi

  umask 077
  cat >"${env_file}" <<EOF
PG_PASSWORD=${pg_pass}
WORKERS=${workers}
EOF
  chmod 600 "${env_file}"
  ok "Создан ${env_file} (WORKERS=${workers}, случайный пароль БД)"
}

open_lan_firewall() {
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    log "Настраиваю ufw: открываю порт 8000/tcp..."
    ufw allow 8000/tcp >/dev/null 2>&1 || true
    ok "Порт 8000/tcp открыт в ufw"
  fi
}

wait_health() {
  log "Ожидаю готовности сервера (${HEALTH_URL})..."
  local i
  for i in $(seq 1 45); do
    if curl -fsS "${HEALTH_URL}" >/dev/null 2>&1; then
      ok "Сервер SglMark готов к работе"
      return 0
    fi
    sleep 2
  done
  warn "Сервер не ответил за 90 секунд. Последние строки лога:"
  (cd "${INSTALL_DIR}" && "${COMPOSE_CMD[@]}" logs --tail=40 sglmark || true)
  die "Запуск завершился с ошибкой"
}

detect_lan_ip() {
  local ip=""
  if command -v hostname >/dev/null 2>&1; then
    ip="$(hostname -I 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i !~ /^127\.|^172\.17\./){print $i; exit}}' || true)"
  fi
  echo "${ip:-<IP-сервера>}"
}

cmd_install() {
  require_root
  ensure_deps
  ensure_docker
  download_and_extract
  ensure_env
  open_lan_firewall

  log "Собираю и запускаю контейнеры SglMark + PostgreSQL 16..."
  (cd "${INSTALL_DIR}" && "${COMPOSE_CMD[@]}" up -d --build)
  wait_health

  local lan_ip
  lan_ip="$(detect_lan_ip)"
  printf '\n\033[1;32m════════════════════════════════════════════════════════════\033[0m\n'
  printf '\033[1;32m  SglMark успешно установлен!\033[0m\n'
  printf '\033[1;32m════════════════════════════════════════════════════════════\033[0m\n'
  printf '  Адрес в локальной сети: \033[1mhttp://%s:8000\033[0m\n' "${lan_ip}"
  printf '  Каталог установки:      %s\n' "${INSTALL_DIR}"
  printf '  Первый вход:            логин \033[1madmin\033[0m / пароль \033[1mD38eCyCFUwZdBwvZuPRo\033[0m\n'
  printf '  Важно:                  сразу смените пароль в «Настройки → Пользователи»\n'
  printf '  Обновление:             curl -fsSL https://raw.githubusercontent.com/%s/%s/install.sh | sudo bash -s -- --update\n' "${REPO}" "${BRANCH}"
  printf '  Удаление (без БД):      curl -fsSL https://raw.githubusercontent.com/%s/%s/install.sh | sudo bash -s -- --uninstall\n' "${REPO}" "${BRANCH}"
  printf '  Полное удаление (с БД): curl -fsSL https://raw.githubusercontent.com/%s/%s/install.sh | sudo bash -s -- --purge\n\n' "${REPO}" "${BRANCH}"
}

cmd_update() {
  require_root
  ensure_deps
  ensure_docker
  [[ -f "${INSTALL_DIR}/docker-compose.yml" ]] || die "SglMark не найден в ${INSTALL_DIR}. Для установки запустите скрипт без --update."

  download_and_extract
  ensure_env
  log "Пересобираю и перезапускаю контейнеры (БД и .env сохраняются)..."
  (cd "${INSTALL_DIR}" && "${COMPOSE_CMD[@]}" up -d --build)
  wait_health
  ok "SglMark обновлён! Адрес в локальной сети: http://$(detect_lan_ip):8000"
}

cmd_uninstall() {
  require_root
  [[ -f "${INSTALL_DIR}/docker-compose.yml" ]] || die "SglMark не найден в ${INSTALL_DIR}."
  detect_compose || ensure_docker
  log "Останавливаю и удаляю контейнеры и образ SglMark (база данных и файлы сохраняются)..."
  (cd "${INSTALL_DIR}" && "${COMPOSE_CMD[@]}" down --rmi local)
  ok "Контейнеры и образ удалены. База данных сохранена в томах Docker (sglmark-pg, sglmark-data)."
}

cmd_purge() {
  require_root
  if [[ -f "${INSTALL_DIR}/docker-compose.yml" ]]; then
    detect_compose || ensure_docker
    log "Удаляю контейнеры, образ и все тома Docker (включая базу данных и бэкапы)..."
    (cd "${INSTALL_DIR}" && "${COMPOSE_CMD[@]}" down -v --rmi local)
  fi
  if [[ -n "${INSTALL_DIR}" && "${INSTALL_DIR}" != "/" && -d "${INSTALL_DIR}" ]]; then
    rm -rf -- "${INSTALL_DIR}"
  fi
  ok "SglMark, база данных, тома и ${INSTALL_DIR} полностью удалены."
}

case "${1:-}" in
  ""|"--install") cmd_install ;;
  "--update")     cmd_update ;;
  "--uninstall")  cmd_uninstall ;;
  "--purge")      cmd_purge ;;
  "-h"|"--help")
    printf 'Использование: %s [--install | --update | --uninstall | --purge]\n' "$0"
    ;;
  *)
    die "Неизвестный параметр: $1. Доступно: --install, --update, --uninstall, --purge"
    ;;
esac
