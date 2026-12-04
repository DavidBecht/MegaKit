#!/usr/bin/env python3
"""Baut den Browser-Simulator: dist/megasim-web.js und dist/megasim-web.html.

    python3 megasim/web/bau.py [--version X.Y.Z]

Laeuft unter Linux (CI: ubuntu-latest) oder unter Windows in WSL:
    wsl python3 megasim/web/bau.py
Braucht git, make und gcc. Das Netz nur beim ersten Mal (xcc holen).

Schritte:
  1. xcc (https://github.com/tyfkda/xcc, MIT) im festen Stand XCC_COMMIT nach
     build/xcc holen und den Compiler wcc bauen. Er uebersetzt C direkt nach
     WebAssembly. Dabei entstehen auch die Objektdateien der C-Bibliothek.
  2. wcc uebersetzt sich selbst: cc.wasm, der Compiler fuer den Browser.
  3. Compiler, Header, C-Bibliothek, megalib, fake_avr, fake_src und die
     Dateien hier in megasim_web.js einsetzen -> dist/megasim-web.js.
     Dazu die Vorschlagsliste fuer die Code-Vervollstaendigung (vorschlaege.py).
  4. Den Editor (editor/, CodeMirror) mit npm und esbuild buendeln und mit
     seite.html und den Doku-Beispielen -> dist/megasim-web.html.
     Ohne npm (etwa in WSL) wird ein schon gebautes editor/dist/editor.js
     genommen: unter Windows vorher  cd megasim/web/editor && npm ci && npm run bau

Gebaut wird in ~/.cache/megasim-web (oder MEGASIM_WEB_BUILD), nicht im Repository.
Die C-Bibliothek wird nicht als Archiv (.a) gelinkt, sondern als einzelne
Objektdateien. So braucht es kein llvm-ar.
"""
import argparse
import base64
import glob
import json
import os
import re
import shutil
import subprocess
import sys

import vorschlaege

XCC_REPO = "https://github.com/tyfkda/xcc.git"
XCC_COMMIT = "761375d2841ec3648dd3d53dd6a3b9a2f9e2eb55"   # 28.11.2026

HIER = os.path.dirname(os.path.abspath(__file__))
WURZEL = os.path.dirname(os.path.dirname(HIER))
# Nicht im Repository: Der Ordner liegt oft in OneDrive, und xcc mit seinen
# Objektdateien muss dort nicht mitsynchronisiert werden.
BUILD = os.environ.get("MEGASIM_WEB_BUILD") or os.path.join(
    os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "megasim-web")
DIST = os.path.join(HIER, "dist")
XCC = os.path.join(BUILD, "xcc")
MEGASIM = os.path.join(WURZEL, "megasim")
MEGALIB = os.path.join(WURZEL, "megalib", "megalib")
BEISPIELE = os.path.join(WURZEL, "docs", "beispiele")


def abbruch(text):
    sys.exit(f"[bau] {text}")


def lauf(befehl, **kw):
    zeigen = befehl if len(befehl) <= 8 else befehl[:4] + [f"... ({len(befehl) - 4} weitere)"]
    print("[bau] " + " ".join(os.path.basename(z) if os.sep in z else z for z in zeigen))
    subprocess.run(befehl, check=True, **kw)


def xcc_holen():
    if not os.path.isdir(os.path.join(XCC, ".git")):
        os.makedirs(XCC, exist_ok=True)
        lauf(["git", "init", "-q"], cwd=XCC)
        lauf(["git", "remote", "add", "origin", XCC_REPO], cwd=XCC)
    kopf = subprocess.run(["git", "rev-parse", "HEAD"], cwd=XCC, capture_output=True, text=True).stdout.strip()
    if kopf != XCC_COMMIT:
        lauf(["git", "fetch", "-q", "--depth", "1", "origin", XCC_COMMIT], cwd=XCC)
        lauf(["git", "checkout", "-q", "--force", "FETCH_HEAD"], cwd=XCC)


def xcc_bauen():
    """wcc und die C-Bibliothek bauen, dann wcc mit sich selbst zu cc.wasm uebersetzen."""
    # wcc-libs ruft llvm-ar auf; gebraucht werden aber nur die Objektdateien.
    werkzeug = os.path.join(BUILD, "werkzeug")
    os.makedirs(werkzeug, exist_ok=True)
    ar = os.path.join(werkzeug, "llvm-ar")
    with open(ar, "w") as f:
        f.write("#!/bin/sh\n# Platzhalter: bau.py linkt die Objektdateien einzeln\nexit 0\n")
    os.chmod(ar, 0o755)
    env = dict(os.environ, PATH=werkzeug + os.pathsep + os.environ["PATH"])
    kerne = str(os.cpu_count() or 2)
    lauf(["make", "-j", kerne, "wcc"], cwd=XCC, env=env, stdout=subprocess.DEVNULL)

    # Selbst uebersetzen: make wcc-gen2 baut die Objektdateien und scheitert erst
    # beim Linken gegen die (fehlenden) Archive. Gelinkt wird danach von Hand.
    subprocess.run(["make", "-k", "-j", kerne, "wcc-gen2"], cwd=XCC, env=env,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    objs = sorted(glob.glob(os.path.join(XCC, "obj", "gen2wcc", "*.o")))
    libc = sorted(glob.glob(os.path.join(XCC, "libsrc", "obj", "wcc", "*.o")))
    if len(objs) < 20 or len(libc) < 100:
        abbruch(f"xcc unvollstaendig gebaut ({len(objs)} Compiler-, {len(libc)} Bibliotheksdateien)")
    cc = os.path.join(BUILD, "cc.wasm")
    lauf([os.path.join(XCC, "wcc"), "-nostdlib", "-o", cc] + objs + libc)
    return cc, libc


def megalib_version():
    with open(os.path.join(MEGALIB, "megalib_version.h"), encoding="utf-8") as f:
        t = re.search(r'#define\s+MEGALIB_VERSION\s+"([^"]+)"', f.read())
    return t.group(1) if t else "?"


def einpacken(cc, libc):
    daten = {}

    def nimm(ziel, quelle):
        with open(quelle, "rb") as f:
            daten[ziel] = base64.b64encode(f.read()).decode("ascii")

    def baum(ziel, ordner, endungen):
        for pfad, _, namen in os.walk(ordner):
            for n in sorted(namen):
                if n.endswith(endungen):
                    rel = os.path.relpath(os.path.join(pfad, n), ordner).replace(os.sep, "/")
                    nimm(f"{ziel}/{rel}", os.path.join(pfad, n))

    nimm("/usr/bin/cc.wasm", cc)
    baum("/usr/include", os.path.join(XCC, "include"), (".h",))
    for o in libc:
        nimm("/usr/lib/obj/" + os.path.basename(o), o)
    baum("/megasim/fake_avr", os.path.join(MEGASIM, "fake_avr"), (".h",))
    baum("/megasim/fake_src", os.path.join(MEGASIM, "fake_src"), (".h", ".c"))
    for n in ("sim_web.c", "vorspann.h", "vorspann_basis.h"):
        nimm("/megasim/web/" + n, os.path.join(HIER, n))
    baum("/vorlage/megalib", MEGALIB, (".h", ".c"))
    return daten


DEMO_TITEL = {"traffic_racer": "Traffic Racer", "lama_demo": "Lama", "grafik_demo": "Grafik-Demo",
              "selftest": "Selbsttest", "tontest": "Tontest"}


def demos_lesen():
    """Die Demos aus megalib/demos als Projekte mit mehreren Dateien.

    Jede Demo hat eine Funktion name_run(), die megalib/main.c aufruft. Im Browser
    bekommt sie ein kurzes main.c dazu; die Dateien liegen wie im Repository unter
    demos/, damit ihre Includes ("../../megalib/...") passen. Nur Dateien, die git
    kennt: Eigene, noch nicht eingecheckte Ordner kommen nicht in die Seite.
    """
    ordner = os.path.join(WURZEL, "megalib", "demos")
    try:
        aus = subprocess.run(["git", "ls-files", "-z", "--", "megalib/demos"], cwd=WURZEL,
                             capture_output=True, check=True).stdout.decode("utf-8")
        pfade = [os.path.join(WURZEL, p) for p in aus.split("\0") if p.endswith((".c", ".h"))]
    except (OSError, subprocess.CalledProcessError):
        abbruch("git ls-files fuer megalib/demos ging nicht")
    gruppen = {}
    for p in pfade:
        rel = os.path.relpath(p, ordner).replace(os.sep, "/")
        gruppen.setdefault(rel.split("/")[0] if "/" in rel else rel[:-2], []).append(rel)
    demos = {}
    for name, dateien in sorted(gruppen.items()):
        projekt = {}
        for rel in sorted(dateien):
            with open(os.path.join(ordner, *rel.split("/")), encoding="utf-8") as f:
                projekt["demos/" + rel] = f.read()
        start = [m.group(1) for t in projekt.values()
                 for m in re.finditer(r"^void\s+(\w+_run)\s*\(\s*void\s*\)\s*\{", t, re.M)]
        if len(start) != 1:
            print(f"[bau] Demo {name} ausgelassen: keine eindeutige Funktion ..._run(void)")
            continue
        titel = DEMO_TITEL.get(name, name)
        projekt = {"main.c": (f"// Demo: {titel} (megalib/demos/{name})\n// Startet die Demo wie megalib/main.c.\n\n"
                              f"void {start[0]}(void);\n\nint main(void)\n{{\n\t{start[0]}();\n\treturn 0;\n}}\n"),
                   **projekt}
        demos[name] = {"titel": titel, "dateien": projekt}
    return demos


def editor_bauen():
    """CodeMirror-Editor buendeln -> editor/dist/editor.js (window.MEGASIM_EDITOR)."""
    ordner = os.path.join(HIER, "editor")
    fertig = os.path.join(ordner, "dist", "editor.js")
    if shutil.which("npm"):
        if not os.path.isdir(os.path.join(ordner, "node_modules")):
            lauf(["npm", "ci", "--no-audit", "--no-fund"], cwd=ordner)
        lauf(["npm", "run", "--silent", "bau"], cwd=ordner)
    elif os.path.isfile(fertig):
        print("[bau] npm fehlt, nehme das schon gebaute editor/dist/editor.js")
    else:
        abbruch("npm fehlt fuer den Editor. Unter Windows vorher bauen: "
                "cd megasim/web/editor && npm ci && npm run bau")
    with open(fertig, encoding="utf-8") as f:
        return f.read()


def main():
    parser = argparse.ArgumentParser(description="Baut den MEGACARD-Simulator fuer den Browser")
    parser.add_argument("--version", default=None, help="Versionsnummer (Standard: dev-<commit>)")
    a = parser.parse_args()
    if os.name == "nt":
        abbruch("Bitte unter Linux oder in WSL starten: wsl python3 megasim/web/bau.py")
    for w in ("git", "make", "gcc"):
        if not shutil.which(w):
            abbruch(f"{w} fehlt")

    version = a.version
    if not version:
        kurz = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=WURZEL, capture_output=True, text=True).stdout.strip()
        version = "dev-" + (kurz or "lokal")

    xcc_holen()
    cc, libc = xcc_bauen()
    daten = einpacken(cc, libc)

    with open(os.path.join(HIER, "megasim_web.js"), encoding="utf-8") as f:
        js = f.read()
    liste = vorschlaege.erzeugen()
    for marke, wert in (("/*@@DATEN@@*/{}", json.dumps(daten, separators=(",", ":"))),
                        ("/*@@VORSCHLAEGE@@*/[]", json.dumps(liste, ensure_ascii=False, separators=(",", ":"))),
                        ("@@VERSION@@", version), ("@@MEGALIB@@", megalib_version())):
        if marke not in js:
            abbruch(f"Marke {marke} fehlt in megasim_web.js")
        js = js.replace(marke, wert, 1)
    kopf = (f"/* megasim-web {version}, megalib {megalib_version()}. Erzeugt von megasim/web/bau.py.\n"
            f"   Enthaelt xcc (https://github.com/tyfkda/xcc, MIT-Lizenz, Stand {XCC_COMMIT[:12]}). */\n")
    js = kopf + js

    editor = editor_bauen()
    beispiele = {}
    for p in sorted(glob.glob(os.path.join(BEISPIELE, "*.c"))):
        with open(p, encoding="utf-8") as f:
            beispiele[os.path.basename(p)[:-2]] = f.read()
    demos = demos_lesen()
    with open(os.path.join(HIER, "seite.html"), encoding="utf-8") as f:
        seite = f.read()
    seite = (seite.replace("@@VERSION@@", version)
             .replace("/*@@BEISPIELE@@*/{}", json.dumps(beispiele).replace("<", "\\u003c"))
             .replace("/*@@DEMOS@@*/{}", json.dumps(demos).replace("<", "\\u003c"))
             .replace("<!--@@EDITOR@@-->", "<script>\n" + editor.replace("</script", "<\\/script") + "\n</script>")
             .replace("<!--@@SIMULATOR@@-->", "<script>\n" + js.replace("</script", "<\\/script") + "\n</script>"))

    os.makedirs(DIST, exist_ok=True)
    with open(os.path.join(DIST, "megasim-web.js"), "w", encoding="utf-8") as f:
        f.write(js)
    with open(os.path.join(DIST, "megasim-web.html"), "w", encoding="utf-8") as f:
        f.write(seite)
    with open(os.path.join(DIST, "demos.json"), "w", encoding="utf-8") as f:   # fuer tests/test_web.js
        json.dump(demos, f, ensure_ascii=False)
    print(f"[bau] megasim-web {version}: {len(daten)} Dateien, {len(liste)} Vorschlaege, {len(demos)} Demos, "
          f"megasim-web.js {len(js) // 1024} KB, megasim-web.html {len(seite) // 1024} KB")


if __name__ == "__main__":
    main()
