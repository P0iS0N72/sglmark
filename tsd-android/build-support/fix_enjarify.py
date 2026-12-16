"""Правка d8.jar после enjarify (сборка APK без Android SDK, tools/build_tsd_apk.py).

enjarify превращает dex обратно в JVM-классы, но вызовы методов интерфейсов
пишет как Methodref (тег 10) вместо InterfaceMethodref (тег 11) — JVM на них
падает с IncompatibleClassChangeError. Здесь такие ссылки исправляются, а
версия классов поднимается до 52 (Java 8: статические методы интерфейсов).

Запуск: python fix_enjarify.py <вход.jar> <выход.jar>
"""
from __future__ import annotations

import os
import struct
import subprocess
import sys
import zipfile

# Запись пула констант: (тег, смещение в файле, значение)
Entry = tuple[int, int, object]


def parse(b: bytes) -> tuple[list[Entry | None], int]:
    """Пул констант class-файла и смещение сразу за ним."""
    n = struct.unpack(">H", b[8:10])[0]
    i = 10
    ents: list[Entry | None] = [None] * n
    k = 1
    while k < n:
        t = b[i]
        if t == 1:                                   # Utf8
            ln = struct.unpack(">H", b[i + 1:i + 3])[0]
            ents[k] = (t, i, b[i + 3:i + 3 + ln])
            i += 3 + ln
        elif t in (3, 4):                            # Integer, Float
            ents[k] = (t, i, b[i + 1:i + 5])
            i += 5
        elif t in (5, 6):                            # Long, Double — занимают два слота
            ents[k] = (t, i, b[i + 1:i + 9])
            i += 9
            k += 1
        elif t in (7, 8, 16, 19, 20):                # Class, String, MethodType, Module, Package
            ents[k] = (t, i, struct.unpack(">H", b[i + 1:i + 3])[0])
            i += 3
        elif t in (9, 10, 11, 12, 17, 18):           # ссылки, NameAndType, Dynamic
            ents[k] = (t, i, struct.unpack(">HH", b[i + 1:i + 5]))
            i += 5
        elif t == 15:                                # MethodHandle
            ents[k] = (t, i, b[i + 1:i + 4])
            i += 4
        else:
            raise ValueError(f"неизвестный тег пула констант {t}")
        k += 1
    return ents, i


def utf8(ents: list[Entry | None], idx: int) -> str:
    e = ents[idx]
    v = e[2] if e is not None else None
    if not isinstance(v, bytes):
        raise ValueError(f"нет строки в пуле констант #{idx}")
    return v.decode("utf8", "replace")


def class_name(ents: list[Entry | None], class_idx: int) -> str:
    e = ents[class_idx]
    v = e[2] if e is not None else None
    if not isinstance(v, int):
        raise ValueError(f"нет класса в пуле констант #{class_idx}")
    return utf8(ents, v)


def method_owner(ents: list[Entry | None], e: Entry) -> str:
    """Класс-владелец Methodref."""
    ref = e[2]
    if not isinstance(ref, tuple) or not ref or not isinstance(ref[0], int):
        raise ValueError("Methodref без класса")
    return class_name(ents, ref[0])


def jdk_interfaces(names: list[str]) -> set[str]:
    """Какие из классов JDK — интерфейсы (спрашиваем у самой JVM)."""
    with open("jdk.txt", "w", encoding="utf-8") as f:
        f.write("\n".join(names))
    with open("C.java", "w", encoding="utf-8") as f:
        f.write('import java.nio.file.*;public class C{public static void main(String[] a)throws Exception{'
                'for(String s:Files.readAllLines(Paths.get("jdk.txt"))){try{if(Class.forName(s.replace("/","."),false,null)'
                '.isInterface())System.out.println(s);}catch(Throwable t){}}}}')
    env = dict(os.environ)
    env.pop("JAVA_TOOL_OPTIONS", None)
    subprocess.run(["javac", "C.java"], check=True, env=env)
    out = subprocess.run(["java", "-cp", ".", "C"], capture_output=True, text=True, env=env).stdout.split()
    return set(out)


def main(src: str, dst: str) -> None:
    z = zipfile.ZipFile(src)
    classes = {n: z.read(n) for n in z.namelist() if n.endswith(".class")}
    ifaces: set[str] = set()
    refs: set[str] = set()
    for b in classes.values():
        ents, end = parse(b)
        acc, this = struct.unpack(">HH", b[end:end + 4])
        if acc & 0x200:                              # ACC_INTERFACE
            ifaces.add(class_name(ents, this))
        for e in ents:
            if e is not None and e[0] == 10:
                refs.add(method_owner(ents, e))
    jdk = sorted(r for r in refs if r.startswith(("java/", "javax/", "sun/", "jdk/")))
    from_jdk = jdk_interfaces(jdk)
    ifaces |= from_jdk
    print("interfaces", len(ifaces), "jdk-ifaces", len(from_jdk))
    fixed = 0
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as out:
        for n in z.namelist():
            b = z.read(n)
            if n.endswith(".class"):
                ents, _end = parse(b)
                ba = bytearray(b)
                for e in ents:
                    if e is not None and e[0] == 10 and method_owner(ents, e) in ifaces:
                        ba[e[1]] = 11                # Methodref → InterfaceMethodref
                        fixed += 1
                if struct.unpack(">H", ba[6:8])[0] < 52:
                    ba[6:8] = struct.pack(">H", 52)
                b = bytes(ba)
            out.writestr(n, b)
    print("fixed refs", fixed)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
