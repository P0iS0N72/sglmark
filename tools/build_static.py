"""Сборка статики: склейка и сжатие CSS/JS (esbuild, без него — просто склейка)
и сборка static/index.html из static/html. Править нужно исходники.

Порядок файлов в BUNDLES важен: скрипты делят общую глобальную область.
Запуск: python tools/build_static.py; при старте main.py пересобирает сам,
если исходники изменились (build-stamp.json). ?v= в index.html — хэш содержимого.
"""
from __future__ import annotations

import gzip
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(ROOT, "static")

# Сгенерированный исходник: общие правила из Python-модулей — одни данные у
# сервера и у интерфейса. Глобальная JS-переменная → модуль с RULES.
GEN_RULES = "gen:rules"
_GEN_VARS = {
    "MK_RULES": os.path.join(ROOT, "app", "core", "marking_rules.py"),
    "WD_RULES": os.path.join(ROOT, "app", "core", "withdraw_rules.py"),
}

# (выходной файл, [исходники по порядку]) — пути относительно static/
BUNDLES = [
    ("css/icons.min.css", ["css/fonts.css", "css/icons.css"]),
    # Оформление по частям (static/css/app); порядок = каскад, не переставлять.
    ("css/app.min.css", [f"css/app/{n}.css" for n in (
        "01-base", "02-layout", "03-party-vetis-usermenu", "04-validation-operator",
        "05-admin-screens", "06-adaptive-history", "07-sizes-dashboard", "08-polish",
        "09-devices-labels", "10-shop-withdraw", "11-admin-sections", "12-unify",
        "13-redesign")]),
    ("js/app-core.min.js", [GEN_RULES] + [f"js/{n}.js" for n in (
        "pagination", "notify", "app", "app-history", "app-layout", "app-extras", "auth", "upload",
        "db-admin", "cryptopro", "gismt-errors", "history-tables", "scanner",
        "validation", "validation-fs", "validation-check", "validation-fit",
        "valsessions", "valsessions-send", "valsessions-batch", "valrecovery", "valdraft", "withdraw-rules", "withdrawal",
        "party-numbers", "vetis", "report", "circulation", "catalog", "orders",
        "downloads")]),
    ("js/app-ui.min.js", [f"js/{n}.js" for n in (
        "devices", "users", "labels-printers", "labels-templates", "labels-editor",
        "labels-editor-support", "labels-editor-panel", "op-home", "insights",
        "labels-print", "weigh", "agg", "shop", "shop-batch", "upd", "datepicker")]),
    ("tsd/tsd.min.css", ["tsd/tsd.css"]),
    ("tsd/tsd.min.js", ["tsd/tsd.js"]),
]

# Старый Яндекс.Браузер: синтаксис не новее Chrome 80.
TARGET = "chrome80"


def _p(rel: str) -> str:
    return os.path.join(STATIC, rel)


def _find_esbuild() -> str | None:
    """Путь к esbuild: SGLMARK_ESBUILD, затем PATH, затем node_modules/.bin.

    PATH перебирается вручную: shutil.which на Windows до Python 3.12 ограничен."""
    cand: list[str] = []
    env = os.environ.get("SGLMARK_ESBUILD")
    if env:
        cand.append(env)
    names = ["esbuild.cmd", "esbuild.exe", "esbuild"] if os.name == "nt" else ["esbuild"]
    for d in os.environ.get("PATH", "").split(os.pathsep):
        if d:
            cand.extend(os.path.join(d, n) for n in names)
    cand.append(os.path.join(ROOT, "node_modules", ".bin", "esbuild"))
    for c in cand:
        if os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return None


def _gen_source() -> str:
    """Текст сгенерированного исходника: var MK_RULES={...}; var WD_RULES={...}."""
    import importlib.util
    out = ["/* Сгенерировано из app/core/*_rules.py — не править */"]
    for var, path in _GEN_VARS.items():
        spec = importlib.util.spec_from_file_location("_gen_" + var.lower(), path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        out.append("var " + var + "=" + json.dumps(mod.RULES, ensure_ascii=False, separators=(",", ":")) + ";")
    return "\n".join(out) + "\n"


def _concat(srcs: list[str], is_js: bool) -> str:
    parts = []
    for s in srcs:
        if s == GEN_RULES:
            parts.append(_gen_source() + "\n;\n")
            continue
        with open(_p(s), encoding="utf-8") as f:
            txt = f.read()
        # «;» между файлами — чтобы файл без точки с запятой в конце не
        # склеился со следующим в одно выражение.
        parts.append(txt + ("\n;\n" if is_js else "\n"))
    return "".join(parts)


_CSS_TOKEN = re.compile(
    r'("(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|url\(\s*(?:"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|[^)\r\n]*)\s*\))|/\*.*?\*/',
    re.S,
)


def _minify_css_py(css: str) -> str:
    """Безопасная минификация CSS на Python (когда esbuild отсутствует в контейнере).

    Строки в кавычках и url(...) сохраняются без изменений; пробелы вокруг
    «+» и «-» не трогаются, чтобы не повредить calc() и clamp().
    """
    saved: list[str] = []

    def _keep(m: re.Match) -> str:
        tok = m.group(1)
        if tok is None:
            return " "  # комментарий /* ... */
        idx = len(saved)
        saved.append(tok)
        return f"\x00CSS{idx}\x00"

    out = _CSS_TOKEN.sub(_keep, css)
    out = re.sub(r"\s+", " ", out)
    out = re.sub(r"\s*([{}:;,>~])\s*", r"\1", out)
    out = out.replace(";}", "}").strip()
    if saved:
        out = re.sub(r"\x00CSS(\d+)\x00", lambda m: saved[int(m.group(1))], out)
    return out + "\n"


def _minify(esbuild: str, code: str, ext: str) -> str:
    with tempfile.TemporaryDirectory() as td:
        src = os.path.join(td, "in" + ext)
        out = os.path.join(td, "out" + ext)
        with open(src, "w", encoding="utf-8") as f:
            f.write(code)
        # Без --bundle и без --format: глобальные имена (их вызывают
        # onclick="..." в разметке) не переименовываются и не выбрасываются.
        subprocess.run([esbuild, src, "--minify", f"--target={TARGET}", "--charset=utf8",
                        "--log-level=error", f"--outfile={out}"], check=True, timeout=120)
        with open(out, encoding="utf-8") as f:
            return f.read()


def _file_ver(rel: str) -> str:
    path = _p(rel)
    if not os.path.isfile(path):
        return ""
    with open(path, "rb") as f:
        return hashlib.sha1(f.read()).hexdigest()[:10]


def _update_html_versions(rel_html: str, versions: dict[str, str]) -> None:
    idx = _p(rel_html)
    if not os.path.isfile(idx):
        return
    with open(idx, encoding="utf-8") as f:
        html = f.read()
    new = html
    for rel, v in versions.items():
        if not v:
            continue
        new = re.sub(r'((?:^|["/])' + re.escape(rel) + r')\?v=[0-9a-zA-Z]+', r'\1?v=' + v, new)
    if new != html:
        with open(idx, "w", encoding="utf-8") as f:
            f.write(new)


def _update_index(versions: dict[str, str]) -> None:
    _update_html_versions("index.html", versions)


# ── Сборка index.html из частей ──
# static/html/index.html + sections/, modals/; <!--#include путь--> подставляет
# файл. Результат — без комментариев и отступов; static/index.html перезаписывается.
HTML_DIR = "html"
_INC = re.compile(r"<!--#include ([^ >]+?)-->")


def _html_sources() -> list[str]:
    base = _p(HTML_DIR)
    out = []
    for dp, _dn, fn in os.walk(base):
        for f in fn:
            if f.endswith(".html"):
                out.append(os.path.relpath(os.path.join(dp, f), STATIC).replace(os.sep, "/"))
    return sorted(out)


def _assemble_html() -> str:
    def load(rel: str, depth: int = 0) -> str:
        if depth > 5:
            raise ValueError("слишком глубокая вложенность include: " + rel)
        with open(_p(HTML_DIR + "/" + rel), encoding="utf-8") as f:
            txt = f.read()
        if txt.endswith("\n") and depth:
            txt = txt[:-1]
        return _INC.sub(lambda m: load(m.group(1), depth + 1), txt)
    return load("index.html")


def _minify_html(html: str) -> str:
    # <!--suppress …--> оставляем — указание для IDE.
    html = re.sub(r"<!--(?!#|suppress ).*?-->", "", html, flags=re.S)
    lines = [ln.strip() for ln in html.split("\n")]
    return "\n".join(ln for ln in lines if ln) + "\n"


def build_html(minify: bool = True) -> int:
    """Собирает static/index.html из static/html. Возвращает размер."""
    if not os.path.isfile(_p(HTML_DIR + "/index.html")):
        return 0
    html = _assemble_html()
    if minify:
        html = _minify_html(html)
    tmp = _p("index.html") + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(html)
    os.replace(tmp, _p("index.html"))
    return len(html.encode("utf-8"))


def _write_gz(rel: str, data: bytes) -> None:
    """Записывает предсжатый .gz (уровень 9) рядом с бандлом для раздачи без нагрузки CPU."""
    gz_data = gzip.compress(data, compresslevel=9, mtime=0)
    tmp = _p(rel) + ".gz.tmp"
    with open(tmp, "wb") as f:
        f.write(gz_data)
    os.replace(tmp, _p(rel) + ".gz")


def build(minify: bool = True, quiet: bool = False) -> dict:
    esb = _find_esbuild() if minify else None
    versions, report = {}, {}
    html_size = build_html(minify)
    for out, srcs in BUNDLES:
        is_js = out.endswith(".js")
        code = _concat(srcs, is_js)
        size_in = len(code.encode("utf-8"))
        if esb:
            code = _minify(esb, code, ".js" if is_js else ".css")
        elif minify and not is_js:
            code = _minify_css_py(code)
        data = code.encode("utf-8")
        tmp = _p(out) + ".tmp"
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, _p(out))
        _write_gz(out, data)
        versions[out] = hashlib.sha1(data).hexdigest()[:10]
        report[out] = (size_in, len(data))
    for tsd_rel in ("tsd/tsd.css", "tsd/tsd.js", "tsd/zxw-bin.js", "tsd/zxw.js", "tsd/zxing.min.js"):
        if os.path.isfile(_p(tsd_rel)):
            with open(_p(tsd_rel), "rb") as f:
                _write_gz(tsd_rel, f.read())
    fav_v = _file_ver("favicon.svg")
    if fav_v:
        for ic_name in ("favicon.svg", "favicon-32.png", "favicon.ico", "apple-touch-icon.png"):
            versions[ic_name] = fav_v
    _update_index(versions)
    tsd_versions = {
        "tsd.min.css": versions.get("tsd/tsd.min.css") or _file_ver("tsd/tsd.min.css"),
        "tsd.min.js": versions.get("tsd/tsd.min.js") or _file_ver("tsd/tsd.min.js"),
        "favicon.svg": fav_v,
        "apple-touch-icon.png": fav_v,
    }
    _update_html_versions("tsd/index.html", tsd_versions)
    stamp = {out: _src_hash(srcs) for out, srcs in BUNDLES}
    if html_size:
        stamp["index.html"] = _src_hash(_html_sources())
    for extra in ("favicon.svg", "tsd/tsd.css", "tsd/tsd.js"):
        if os.path.isfile(_p(extra)):
            stamp[extra] = _src_hash([extra])
    with open(_p(STAMP), "w", encoding="utf-8") as f:
        json.dump(stamp, f, indent=1)
    if not quiet:
        mode = "сжатие esbuild" if esb else ("встроенное сжатие CSS (esbuild не найден)" if minify else "без сжатия")
        print(f"Сборка статики ({mode}):")
        for out, (a, b) in report.items():
            print(f"  {out:22s} {a // 1024:5d} КБ -> {b // 1024:5d} КБ")
        if html_size:
            print(f"  {'index.html':22s} из static/html -> {html_size // 1024:5d} КБ")
    return report


STAMP = "build-stamp.json"  # в static/: хэш исходников, из которых собран каждый файл


def _src_hash(srcs: list[str]) -> str:
    h = hashlib.sha1()
    for s in srcs:
        for path in (_GEN_VARS.values() if s == GEN_RULES else [_p(s)]):
            with open(path, "rb") as f:
                h.update(f.read())
    return h.hexdigest()


def _read_stamp() -> dict:
    try:
        with open(_p(STAMP), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def is_stale() -> bool:
    """Нужна ли пересборка — по содержимому: даты при копировании проекта меняются."""
    stamp = _read_stamp()
    for out, srcs in BUNDLES:
        if not os.path.exists(_p(out)) or stamp.get(out) != _src_hash(srcs):
            return True
    if os.path.isfile(_p(HTML_DIR + "/index.html")) and stamp.get("index.html") != _src_hash(_html_sources()):
        return True
    for extra in ("favicon.svg", "tsd/tsd.css", "tsd/tsd.js"):
        if os.path.isfile(_p(extra)) and stamp.get(extra) != _src_hash([extra]):
            return True
    return False


def ensure_built(log=None) -> None:
    """Вызывается при старте приложения: пересобирает, если исходники изменились."""
    try:
        if is_stale():
            build(quiet=True)
            if log:
                log.info("Статика пересобрана (исходники новее сборки)")
    except Exception as e:  # noqa: BLE001 — без пересборки работает прежняя сборка
        if log:
            log.warning("Сборка статики не выполнена: %s", e)


if __name__ == "__main__":
    build(minify="--no-minify" not in sys.argv)
