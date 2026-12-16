#!/usr/bin/env python3
"""Сборка приложения ТСД (tsd-android/) в static/tsd/sglmark-tsd.apk.

Android SDK и Gradle не нужны: всё берётся из npm и PyPI (доступны там, где
закрыты сайты Google) и кладётся в tsd-android/.toolcache:
  aapt2                — из npm-пакета aaptjs3 (ресурсы и манифест);
  d8 (Java → dex)      — из npm-пакета d8-termux: там он в формате Android,
                         переводится в обычный jar утилитой enjarify (PyPI)
                         и правится fix_enjarify.py;
  подпись v1+v2+v3     — npm-пакет apk_sign_ts.
Вместо android.jar — заглушки классов (build-support/stubs) для компиляции и
ресурсы фреймворка с настоящими номерами атрибутов (build-support/framework).

Нужны: Python 3, Java 17+ (javac), Node.js с npm, openssl.
Запуск:  python3 tools/build_tsd_apk.py      (первый раз — несколько минут)

Ключ подписи — tsd-android/signing/. Храните его: обновление приложения на
ТСД ставится поверх старого только с той же подписью.
"""
from __future__ import annotations

import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "tsd-android"
SUP = APP / "build-support"
CACHE = APP / ".toolcache"
WWW = ROOT / "static" / "tsd"
OUT = WWW / "sglmark-tsd.apk"
SIGN = APP / "signing"
ENV = {k: v for k, v in os.environ.items() if k != "JAVA_TOOL_OPTIONS"}


def run(cmd, cwd=None, quiet=False):
    r = subprocess.run([str(c) for c in cmd], cwd=cwd, env=ENV, capture_output=True, text=True)
    if r.returncode != 0:
        sys.stderr.write(r.stdout[-4000:] + r.stderr[-4000:])
        raise SystemExit(f"Ошибка: {' '.join(map(str, cmd[:3]))}…")
    if not quiet and r.stderr.strip():
        msg = "\n".join(l for l in r.stderr.splitlines() if "Picked up JAVA_TOOL_OPTIONS" not in l)
        if msg.strip():
            print(msg[-1500:])
    return r.stdout


def npm_fetch(pkg: str, dest: Path) -> Path:
    if not (dest / "package").exists():
        dest.mkdir(parents=True, exist_ok=True)
        run(["npm", "pack", pkg, "--silent"], cwd=dest)
        tgz = next(dest.glob("*.tgz"))
        run(["tar", "xzf", tgz.name], cwd=dest)
    return dest / "package"


def tools() -> dict:
    CACHE.mkdir(exist_ok=True)
    aapt2 = CACHE / "aapt2"
    if not aapt2.exists():
        p = npm_fetch("aaptjs3@2.0.2", CACHE / "aaptjs3")
        shutil.copy(p / "bin" / "x64" / "linux" / "aapt2", aapt2)
        aapt2.chmod(0o755)
    d8 = CACHE / "d8.jar"
    if not d8.exists():
        p = npm_fetch("d8-termux@1.0.0", CACHE / "d8-termux")
        enj = CACHE / "enjarify"
        if not (enj / "enjarify").exists():
            enj.mkdir(exist_ok=True)
            run([sys.executable, "-m", "pip", "download", "enjarify-adapter==1.0.2", "--no-deps", "-q", "-d", enj])
            with zipfile.ZipFile(next(enj.glob("*.whl"))) as z:
                z.extractall(enj)
        dexapk = CACHE / "d8-dex.apk"
        shutil.copy(p / "d8.jar", dexapk)
        raw = CACHE / "d8-raw.jar"
        print("Перевод d8 в формат JVM (enjarify, ~3 мин)…")
        run([sys.executable, "-I", "-c",
             "import sys;sys.path.insert(0,sys.argv[1]);"
             "sys.argv=['enjarify',sys.argv[2],'-o',sys.argv[3],'-f','-q'];"
             "from enjarify.main import main;main()", enj, dexapk, raw], quiet=True)
        work = CACHE / "fix"
        work.mkdir(exist_ok=True)
        run([sys.executable, SUP / "fix_enjarify.py", raw, d8], cwd=work)
    signer = CACHE / "signer" / "node_modules" / "apk_sign_ts"
    if not signer.exists():
        (CACHE / "signer").mkdir(exist_ok=True)
        run(["npm", "init", "-y"], cwd=CACHE / "signer", quiet=True)
        run(["npm", "i", "apk_sign_ts@1.0.1", "--silent"], cwd=CACHE / "signer", quiet=True)
    return {"aapt2": aapt2, "d8": d8, "signer": CACHE / "signer"}


def keys():
    SIGN.mkdir(exist_ok=True)
    key, crt = SIGN / "sglmark-tsd.key.pem", SIGN / "sglmark-tsd.cert.pem"
    if not key.exists():
        if crt.exists():
            raise SystemExit(
                "ОШИБКА: найден tsd-android/signing/sglmark-tsd.cert.pem, но отсутствует "
                "приватный ключ sglmark-tsd.key.pem! Генерация нового ключа сломает "
                "обновление APK поверх установленного на ТСД. Верните оригинальный key.pem."
            )
        print("ВНИМАНИЕ: ключ подписи не найден — генерирую новую пару в tsd-android/signing/")
        run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt,
             "-days", "10950", "-subj", "/CN=SglMark TSD/O=SglMark"], quiet=True)
    else:
        print("Подпись APK существующим ключом: tsd-android/signing/sglmark-tsd.key.pem")
    return key, crt


def align(src: Path, dst: Path):
    """Как zipalign: несжатые файлы — с границы 4 байт (resources.arsc и др.)."""
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w") as zout:
        for info in zin.infolist():
            data = zin.read(info.filename)
            ni = zipfile.ZipInfo(info.filename, date_time=(1981, 1, 1, 0, 0, 0))
            ni.compress_type = info.compress_type
            ni.external_attr = info.external_attr
            if ni.compress_type == zipfile.ZIP_STORED:
                off = zout.fp.tell() + 30 + len(ni.filename.encode())
                pad = (-(off + 4)) % 4
                ni.extra = struct.pack("<HH", 0xD935, pad) + b"\0" * pad
            zout.writestr(ni, data)


def sync_rules():
    """Справочник причин вывода из оборота внутри tsd.js (между /*RULES*/ и
    /*/RULES*/) — из app/core/withdraw_rules.py: ТСД выбирает причину даже без
    сети и до первого обмена с сервером (с сервера приходит тот же справочник)."""
    import json
    import sys
    sys.path.insert(0, str(ROOT))
    from app.core import withdraw_rules as wr
    from app.core.marking_rules import PG_NAMES
    data = {"actionGroups": wr.RULES["actionGroups"], "actions": wr.ACTIONS, "avail": wr.AVAIL,
            "alternatives": wr.ALTERNATIVES, "priceActions": wr.PRICE_ACTIONS, "groups": PG_NAMES}
    f = WWW / "tsd.js"
    src = f.read_text(encoding="utf-8")
    new = re.sub(r"/\*RULES\*/.*?/\*/RULES\*/",
                 lambda _m: "/*RULES*/" + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "/*/RULES*/",
                 src, flags=re.S)
    if new != src:
        f.write_text(new, encoding="utf-8")


# XML с пространством имён android: создаются при сборке (в исходниках их нет —
# IDE без Android-плагина не знает этой схемы и подсвечивает «URI is not registered»).
# Это имя пространства имён Android (не адрес для загрузки), оно обязано быть именно таким.
# noinspection HttpUrlsUsage
NS = "http://schemas.android.com/apk/res/android"
FW_MANIFEST = f'<manifest xmlns:android="{NS}" package="android"/>\n'
MANIFEST = """<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="{ns}"
    package="ru.sglmark.tsd" android:versionCode="{code}" android:versionName="{name}">
    <uses-sdk android:minSdkVersion="23" android:targetSdkVersion="28"/>
    <uses-permission android:name="android.permission.INTERNET"/>
    <uses-permission android:name="android.permission.VIBRATE"/>
    <uses-permission android:name="android.permission.CAMERA"/>
    <!-- обновление сохраняется в «Загрузки» (Download); с Android 10 разрешение не нужно -->
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28"/>
    <!-- установка обновления, скачанного самим приложением -->
    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>
    <uses-feature android:name="android.hardware.camera" android:required="false"/>
    <uses-feature android:name="android.hardware.camera.autofocus" android:required="false"/>
    <application android:label="@string/app_name" android:icon="@mipmap/ic_launcher" android:roundIcon="@mipmap/ic_launcher_round"
        android:allowBackup="false" android:usesCleartextTraffic="true" android:hardwareAccelerated="true"
        android:theme="@android:style/Theme.Material.Light.NoActionBar">
        <activity android:name="ru.sglmark.tsd.MainActivity" android:exported="true" android:launchMode="singleTask"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|screenLayout"
            android:windowSoftInputMode="stateHidden|adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN"/>
                <category android:name="android.intent.category.LAUNCHER"/>
            </intent-filter>
        </activity>
    </application>
</manifest>
"""
# Значок как у программы (static/favicon.svg) для Android 8+: фон — градиент, сверху знак.
ADAPTIVE_ICON = f"""<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="{NS}">
    <background android:drawable="@mipmap/ic_launcher_bg"/>
    <foreground android:drawable="@mipmap/ic_launcher_fg"/>
</adaptive-icon>
"""


def version() -> tuple[str, str]:
    """Версия приложения — tsd-android/version.properties (versionCode, versionName)."""
    props = {}
    for line in (APP / "version.properties").read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            props[k.strip()] = v.strip()
    return props["versionCode"], props["versionName"]


def main():
    sync_rules()
    t = tools()
    code, ver = version()
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "AndroidManifest.xml").write_text(MANIFEST.format(ns=NS, code=code, name=ver), encoding="utf-8")
        (tmp / "fw-manifest.xml").write_text(FW_MANIFEST, encoding="utf-8")
        res = tmp / "res"
        shutil.copytree(APP / "res", res)
        (res / "mipmap-anydpi-v26").mkdir(exist_ok=True)
        for n in ("ic_launcher", "ic_launcher_round"):
            (res / "mipmap-anydpi-v26" / f"{n}.xml").write_text(ADAPTIVE_ICON, encoding="utf-8")
        # 1. ресурсы фреймворка (номера атрибутов android:*)
        run([t["aapt2"], "compile", "--dir", SUP / "framework" / "res", "-o", tmp / "fw.zip"])
        run([t["aapt2"], "link", "--manifest", tmp / "fw-manifest.xml", tmp / "fw.zip",
             "-o", tmp / "fw.apk"])
        # 2. Java → class → dex
        (tmp / "stubs").mkdir()
        (tmp / "cls").mkdir()
        run(["javac", "--release", "8", "-nowarn", "-Xlint:-options", "-d", tmp / "stubs",
             *SUP.joinpath("stubs").rglob("*.java")], quiet=True)
        run(["jar", "cf", tmp / "stubs.jar", "-C", tmp / "stubs", "."])
        run(["javac", "--release", "8", "-nowarn", "-Xlint:-options", "-encoding", "UTF-8",
             "-cp", tmp / "stubs.jar", "-d", tmp / "cls", *APP.joinpath("src").rglob("*.java")], quiet=True)
        run(["java", "-XX:+UnlockDiagnosticVMOptions", "-XX:-BytecodeVerificationRemote",
             "-XX:-BytecodeVerificationLocal", "-cp", t["d8"], "com.android.tools.r8.D8",
             "--release", "--min-api", "23", "--lib", tmp / "stubs.jar", "--output", tmp,
             *(tmp / "cls").rglob("*.class")], quiet=True)
        # 3. ресурсы, манифест, страница (static/tsd) → apk
        # Минифицируем tsd.js / tsd.css (включая актуальные DEF_RULES) через build_static перед упаковкой.
        from tools import build_static
        build_static.build(quiet=True)
        www = tmp / "assets" / "www"
        www.mkdir(parents=True)
        for f in ("index.html", "tsd.min.css", "tsd.min.js", "zxing.min.js", "zxw.js", "zxw-bin.js"):
            if f == "index.html":
                # Внутри APK (file:///android_asset/) query-параметры ?v= не нужны
                # и могут мешать старому WebView на Android 8–10.
                html = (WWW / f).read_text(encoding="utf-8")
                html = re.sub(r'(tsd\.min\.css|tsd\.min\.js)\?v=[0-9a-zA-Z]+', r'\1', html)
                (www / f).write_text(html, encoding="utf-8")
            else:
                shutil.copy(WWW / f, www / f)
        run([t["aapt2"], "compile", "--dir", res, "-o", tmp / "res.zip"])
        run([t["aapt2"], "link", "-I", tmp / "fw.apk", "--manifest", tmp / "AndroidManifest.xml",
             "-A", tmp / "assets", tmp / "res.zip", "-o", tmp / "base.apk"])
        with zipfile.ZipFile(tmp / "base.apk", "a", zipfile.ZIP_DEFLATED) as z:
            z.write(tmp / "classes.dex", "classes.dex")
        align(tmp / "base.apk", tmp / "aligned.apk")
        # 4. подпись v1 + v2 + v3
        key, crt = keys()
        js = (
            "import {readFileSync,writeFileSync} from 'node:fs';"
            "import {ApkSigner,SigningKey} from 'apk_sign_ts';"
            "const [,,i,k,c,o]=process.argv;"
            "const s=new ApkSigner({signingKey:SigningKey.fromPEM(readFileSync(k,'utf8'),readFileSync(c,'utf8'))});"
            "const r=await s.sign(new Uint8Array(readFileSync(i)));writeFileSync(o,r.signedApk);"
        )
        (t["signer"] / "sign.mjs").write_text(js)
        run(["node", t["signer"] / "sign.mjs", tmp / "aligned.apk", key, crt, OUT], cwd=t["signer"])
    (WWW / "apk-version.txt").write_text(ver + "\n")
    print(f"Готово: {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} КБ), версия {ver}")


if __name__ == "__main__":
    main()
