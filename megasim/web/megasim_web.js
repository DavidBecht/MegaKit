/*
 * megasim_web.js — MEGACARD-Simulator im Browser (und in Node).
 *
 * xcc (als WebAssembly) uebersetzt das Projekt mit megalib und der
 * Nachbildung aus megasim/fake_avr und megasim/fake_src nach WebAssembly.
 * Das Programm laeuft in virtueller Zeit, siehe sim_web.c.
 *
 * bau.py setzt die Daten (Compiler, Header, C-Bibliothek, megalib) ein und
 * schreibt dist/megasim-web.js. Schnittstelle:
 *
 *   MEGASIM.version, MEGASIM.megalib
 *   MEGASIM.uebersetzen({ 'main.c': text, ... })
 *       -> { ok: true, wasm, ms, warnungen }
 *        | { ok: false, fehler: text, meldungen: [{ datei, zeile, text }] }
 *   MEGASIM.ablauf(wasm, { schritte, bis })            ohne Fenster, fuer Tests
 *       schritte: [{ zeit, taste: 0..3, gedrueckt }, { zeit, poti }, { zeit, pruefen: name }]
 *       -> { pruefungen: [{ name, zeit, bild, portc }], bild, portc, zeit, fehler? }
 *   MEGASIM.starten(wasm, { tempo, eeprom })           zum Ausprobieren, braucht JSPI
 *       -> { taste(nr, an), poti(wert), stopp(), bild(), portc(), ddrc(), zeit(),
 *            fenster(), eeprom(), fertig }
 *   Tasten wirken wie in megasim nur mit Pull-up: Pin als Eingang (DDRA) und PORTA-Bit gesetzt.
 *   fenster() = Zeichenflaeche von display_draw_init als { x, y, w, h } oder null.
 *   MEGASIM.jspi                                       kann der Browser starten()?
 *   MEGASIM.pixel(bild, x, y)                          ein Pixel des Bildspeichers
 *   MEGASIM.vorschlag(code, zeile, spalte, dateien)    Code-Vervollstaendigung (zeile ab 1, spalte ab 0)
 *       -> Promise<[[name, typ, detail, info]]>        typ wie bei CodeMirror: function, constant, keyword, ...
 *       dateien = uebrige Dateien des Projekts { name: text }, darf fehlen
 *   MEGASIM.signatur(code, zeile, spalte, dateien)     Parameterhilfe in den Klammern eines Aufrufs
 *       -> Promise<{ name, params, aktiv, beschreibung, info } | null>
 *   MEGASIM.eintraege                                  megalib, Register, Bits, ... (aus vorschlaege.py)
 *
 * Zeiten in Sekunden, bild = Uint8Array(1024) wie sim_framebuffer:
 * 8 Seiten zu 128 Spalten, Bit 0 = oberes Pixel der Seite.
 */
(function () {
  'use strict';
  var DATEN = /*@@DATEN@@*/{};
  var VERSION = '@@VERSION@@', MEGALIB = '@@MEGALIB@@';

  var F_CPU = 12000000;
  var utf8 = new TextEncoder(), text = new TextDecoder();
  function b64(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }

  /* Dateien einmal auspacken, danach wiederverwenden */
  var ausgepackt = null, CC = null;
  function dateien() {
    if (!ausgepackt) { ausgepackt = {}; Object.keys(DATEN).forEach(function (p) { ausgepackt[p] = b64(DATEN[p]); }); }
    return ausgepackt;
  }
  function compiler() { if (!CC) CC = new WebAssembly.Module(dateien()['/usr/bin/cc.wasm']); return CC; }

  /* ---------- Kleines WASI im Speicher, genug fuer xcc ----------
     fs: Pfad -> { d: Uint8Array, n: Laenge }. Ein geoeffneter Deskriptor haelt
     sein Objekt selbst, so ueberlebt eine Datei das Loeschen ihres Namens. */
  function wasi(fs, args, aus) {
    var mem, fds = new Map(), naechstes = 4;
    fds.set(3, { dir: '/' });
    function v() { return new DataView(mem.buffer); }
    function u8() { return new Uint8Array(mem.buffer); }
    function str(p, n) { return text.decode(u8().subarray(p, p + n)); }
    function norm(p) { var t = []; p.split('/').forEach(function (s) { if (!s || s === '.') return; if (s === '..') t.pop(); else t.push(s); }); return '/' + t.join('/'); }
    function istOrdner(p) { var q = p === '/' ? '/' : p + '/'; for (var k of fs.keys()) if (k.indexOf(q) === 0) return true; return false; }
    function pfad(fd, pp, pl) { var b = (fds.get(fd) || {}).dir; return b === undefined ? null : norm(b + '/' + str(pp, pl)); }
    function iov(ptr, n, fn) {
      var summe = 0;
      for (var i = 0; i < n; i++) { var b = v().getUint32(ptr + i * 8, true), l = v().getUint32(ptr + i * 8 + 4, true), k = fn(b, l); summe += k; if (k < l) break; }
      return summe;
    }
    function stat(ptr, art, groesse) {
      var d = v(); for (var i = 0; i < 64; i += 4) d.setUint32(ptr + i, 0, true);
      d.setUint8(ptr + 16, art); d.setBigUint64(ptr + 24, 1n, true); d.setBigUint64(ptr + 32, BigInt(groesse), true);
    }
    function Ende(c) { this.code = c; }
    var imp = {
      args_sizes_get: function (pc, ps) { v().setUint32(pc, args.length, true); v().setUint32(ps, args.reduce(function (s, a) { return s + utf8.encode(a).length + 1; }, 0), true); return 0; },
      args_get: function (pa, pb) { var o = pb; args.forEach(function (a, i) { var b = utf8.encode(a); v().setUint32(pa + i * 4, o, true); u8().set(b, o); u8()[o + b.length] = 0; o += b.length + 1; }); return 0; },
      environ_sizes_get: function (pc, ps) { v().setUint32(pc, 0, true); v().setUint32(ps, 0, true); return 0; },
      environ_get: function () { return 0; },
      fd_prestat_get: function (fd, p) { if (fd !== 3) return 8; v().setUint8(p, 0); v().setUint32(p + 4, 1, true); return 0; },
      fd_prestat_dir_name: function (fd, p) { u8()[p] = 47; return 0; },
      fd_fdstat_get: function (fd, p) {
        if (fd >= 3 && !fds.has(fd)) return 8;
        var d = v(); for (var i = 0; i < 24; i += 4) d.setUint32(p + i, 0, true);
        d.setUint8(p, fd < 3 ? 2 : fds.get(fd).dir ? 3 : 4); d.setBigUint64(p + 8, 0xffffffffn, true); d.setBigUint64(p + 16, 0xffffffffn, true); return 0;
      },
      path_open: function (fd, df, pp, pl, of, rb, ri, ff, pfd) {
        var p = pfad(fd, pp, pl), f; if (p === null) return 8;
        if (fs.has(p)) { if (of & 8) fs.get(p).n = 0; f = { obj: fs.get(p), pos: 0 }; }
        else if (istOrdner(p)) f = { dir: p };
        else if (of & 1) { var o = { d: new Uint8Array(4096), n: 0 }; fs.set(p, o); f = { obj: o, pos: 0 }; }
        else return 44;
        var n = naechstes++; fds.set(n, f); v().setUint32(pfd, n, true); return 0;
      },
      fd_close: function (fd) { fds.delete(fd); return 0; },
      fd_read: function (fd, ptr, n, pn) {
        var f = fds.get(fd); if (!f || !f.obj) return 8; var o = f.obj;
        var k = iov(ptr, n, function (b, l) { var t = o.d.subarray(f.pos, Math.min(o.n, f.pos + l)); u8().set(t, b); f.pos += t.length; return t.length; });
        v().setUint32(pn, k, true); return 0;
      },
      fd_write: function (fd, ptr, n, pn) {
        var k;
        if (fd === 1 || fd === 2) { k = iov(ptr, n, function (b, l) { aus.push(text.decode(u8().slice(b, b + l))); return l; }); v().setUint32(pn, k, true); return 0; }
        var f = fds.get(fd); if (!f || !f.obj) return 8; var o = f.obj;
        k = iov(ptr, n, function (b, l) {
          if (f.pos + l > o.d.length) { var neu = new Uint8Array(Math.max(f.pos + l, o.d.length * 2)); neu.set(o.d.subarray(0, o.n)); o.d = neu; }
          o.d.set(u8().subarray(b, b + l), f.pos); f.pos += l; o.n = Math.max(o.n, f.pos); return l;
        });
        v().setUint32(pn, k, true); return 0;
      },
      fd_seek: function (fd, off, wo, pn) {
        var f = fds.get(fd); if (!f || !f.obj) return 8;
        f.pos = Number(off) + (wo === 1 ? f.pos : wo === 2 ? f.obj.n : 0); v().setBigUint64(pn, BigInt(f.pos), true); return 0;
      },
      fd_filestat_get: function (fd, p) { if (fd < 3) { stat(p, 2, 0); return 0; } var f = fds.get(fd); if (!f) return 8; stat(p, f.dir ? 3 : 4, f.dir ? 0 : f.obj.n); return 0; },
      path_filestat_get: function (fd, fl, pp, pl, p) { var q = pfad(fd, pp, pl); if (q === null) return 8; if (fs.has(q)) stat(p, 4, fs.get(q).n); else if (istOrdner(q)) stat(p, 3, 0); else return 44; return 0; },
      path_unlink_file: function (fd, pp, pl) { var q = pfad(fd, pp, pl); if (q === null || !fs.has(q)) return 44; fs.delete(q); return 0; },
      path_create_directory: function () { return 0; },
      clock_time_get: function (id, pr, p) { v().setBigUint64(p, BigInt(Date.now()) * 1000000n, true); return 0; },
      random_get: function (p, n) { for (var i = 0; i < n; i++) u8()[p + i] = (Math.random() * 256) | 0; return 0; },
      proc_exit: function (c) { throw new Ende(c); }
    };
    return { imp: new Proxy(imp, { get: function (o, k) { return o[k] || function () { return 52; }; } }), mem: function (m) { mem = m; }, Ende: Ende };
  }
  function cc(fs, args) {
    var aus = [], w = wasi(fs, ['/usr/bin/cc'].concat(args), aus);
    var inst = new WebAssembly.Instance(compiler(), { wasi_snapshot_preview1: w.imp });
    w.mem(inst.exports.memory);
    var code = 0;
    try { inst.exports._start(); } catch (e) { if (e instanceof w.Ende) code = e.code; else throw e; }
    return { code: code, aus: aus.join('') };
  }

  /* ---------- Uebersetzen, wie megasim (sim.py build) ---------- */
  var ERSETZT = { 'twi_soft.c': 'twi_fake.c', 'random.c': 'fake_random.c' };
  var EXPORTE = ['web_init', 'web_start', 'web_bildspeicher', 'web_pina', 'web_porta', 'web_ddra', 'web_portc', 'web_ddrc', 'web_poti', 'web_eeprom',
    'web_quellen', 'web_periode', 'web_isr', 'web_adc'];
  /* Zeichenflaeche fuer die Anzeige, wie sim.py: nur wenn megalib die Getter hat */
  var FENSTER = ['display_draw_get_x_pos', 'display_draw_get_y_pos', 'display_draw_get_width', 'display_draw_get_height'];
  function meldungen(aus) {
    var m = [], re = /^\/projekt\/([^\s(]+)\((\d+)\): (.*)$/;
    aus.split('\n').forEach(function (z) { var t = re.exec(z); if (t) m.push({ datei: t[1], zeile: Number(t[2]), text: t[3] }); });
    return m;
  }
  function uebersetzen(projekt) {
    var t0 = Date.now(), d = dateien(), fs = new Map();
    function datei(b) { return { d: b, n: b.length }; }
    Object.keys(d).forEach(function (p) {
      if (p.indexOf('/vorlage/') === 0) return;
      if (p !== '/usr/bin/cc.wasm') fs.set(p, datei(d[p]));
    });
    var eigene = Object.keys(projekt);
    var mitMegalib = eigene.some(function (p) { return p.indexOf('megalib/') === 0; });
    if (!mitMegalib) Object.keys(d).forEach(function (p) { if (p.indexOf('/vorlage/') === 0) fs.set('/projekt/' + p.slice(9), datei(d[p])); });
    eigene.forEach(function (p) { fs.set('/projekt/' + p.replace(/^\/+/, ''), datei(typeof projekt[p] === 'string' ? utf8.encode(projekt[p]) : projekt[p])); });

    var imProjekt = Array.from(fs.keys()).filter(function (p) { return p.indexOf('/projekt/') === 0; });
    var name = function (p) { return p.split('/').pop(); };
    var quellen = imProjekt.filter(function (p) { return /\.c$/.test(p) && !ERSETZT[name(p)]; }).map(function (p) { return [p, 'vorspann.h']; });
    var nachbildung = ['/megasim/fake_src/sim_api.c', '/megasim/web/sim_web.c'];
    Object.keys(ERSETZT).forEach(function (o) { if (imProjekt.some(function (p) { return name(p) === o; })) nachbildung.push('/megasim/fake_src/' + ERSETZT[o]); });
    quellen = quellen.concat(nachbildung.map(function (p) { return [p, 'vorspann_basis.h']; }));
    /* Wie megasim: jeder Ordner mit einem Header, aber nicht der Projektstamm */
    var ordner = {};
    imProjekt.forEach(function (p) { if (/\.h$/.test(p)) { var o = p.slice(0, p.lastIndexOf('/')); if (o !== '/projekt') ordner[o] = 1; } });
    var inc = ['-I/megasim/fake_avr', '-I/megasim/fake_src'].concat(Object.keys(ordner).sort().map(function (o) { return '-I' + o; }));

    var objs = [], warnungen = [];
    for (var i = 0; i < quellen.length; i++) {
      var q = quellen[i][0], w = '/tmp/' + i + '_' + name(q);
      fs.set(w, datei(utf8.encode('#include "/megasim/web/' + quellen[i][1] + '"\n#include "' + q + '"\n')));
      var r = cc(fs, ['-c'].concat(inc, ['-DF_CPU=12000000UL', '-DNDEBUG', '-DSIM_WEB', '-o', w.replace(/\.c$/, '.o'), w]));
      if (r.aus.trim()) warnungen.push(r.aus.trim());
      if (r.code) return { ok: false, fehler: r.aus.replace(/\/projekt\//g, ''), meldungen: meldungen(r.aus) };
      objs.push(w.replace(/\.c$/, '.o'));
    }
    var libc = Array.from(fs.keys()).filter(function (p) { return p.indexOf('/usr/lib/obj/') === 0 && !/\/__main_void\.o$/.test(p); });
    var exporte = EXPORTE.slice(), alles = quellen.map(function (q) { var f = fs.get(q[0]); return text.decode(f.d.subarray(0, f.n)); }).join('\n');
    if (FENSTER.every(function (n) { return new RegExp('\\b' + n + '\\s*\\(\\s*void\\s*\\)\\s*\\{').test(alles); })) exporte = exporte.concat(FENSTER);
    var l = cc(fs, ['-nostdlib', '-e', exporte.join(','), '--entry-point=', '-o', '/tmp/a.wasm'].concat(objs, libc));
    if (l.code) {
      var t = l.aus.trim();
      if (/__main_void/.test(t)) t = 'Es fehlt int main(void).';
      else t = t.replace(/^Unresolved: (?:env\.)?(\S+)$/mg, 'Unbekannte Funktion oder Variable: $1');
      return { ok: false, fehler: t, meldungen: [] };
    }
    var a = fs.get('/tmp/a.wasm');
    return { ok: true, wasm: a.d.slice(0, a.n), ms: Date.now() - t0, warnungen: warnungen.join('\n').replace(/\/projekt\//g, '') };
  }

  /* ---------- Die laufende Karte ----------
     Uhr in CPU-Takten. warten() stellt sie vor und arbeitet dabei alle
     faelligen Ereignisse in zeitlicher Reihenfolge ab: Timer-Interrupts und
     (im Ablauf) Tasten, Poti und Pruefpunkte. */
  function Stopp() {}
  var GRENZE_ISR = 2000000;            /* Interrupts je Wartezeit, sonst gilt das Programm als festgefahren */
  function karte(wasm, ereignisse, beiWarten) {
    var K = { takte: 0, inIsr: false, aus: false, ex: null };
    var periode = [], naechste = [];
    function quellenPruefen() {
      for (var q = 0; q < periode.length; q++) {
        var p = K.ex.web_periode(q);
        if (p !== periode[q]) { periode[q] = p; naechste[q] = p ? K.takte + p : Infinity; }
      }
    }
    function warten(t) {
      if (K.aus) throw new Stopp();
      var ziel = K.takte + t;
      if (K.inIsr) { K.takte = ziel; return; }
      var anzahl = 0;
      for (;;) {
        quellenPruefen();
        var wann = Infinity, welche = -1;
        for (var q = 0; q < periode.length; q++) if (naechste[q] < wann) { wann = naechste[q]; welche = q; }
        var e = ereignisse && ereignisse.length ? ereignisse[0] : null;
        if (e && e.takte <= wann) { wann = e.takte; welche = -2; }
        if (wann > ziel) break;
        K.takte = Math.max(K.takte, wann);
        if (welche === -2) { ereignisse.shift(); e.tun(K); if (K.aus) throw new Stopp(); continue; }
        naechste[welche] += periode[welche];
        if (++anzahl > GRENZE_ISR) throw new Error('Zu viele Interrupts: Ein Timer ist zu schnell eingestellt.');
        K.inIsr = true;
        try { K.ex.web_isr(welche); } finally { K.inIsr = false; }
      }
      K.takte = ziel;
      K.ex.web_adc();
      return beiWarten ? beiWarten(K) : undefined;
    }
    var stumm = new Proxy({}, { get: function () { return function () { return 8; }; } });
    var importe = { wasi_snapshot_preview1: stumm, env: { web_warten: K.jspi ? null : warten } };
    K.warten = warten;
    K.importe = importe;
    K.anlegen = function (ww) {
      importe.env.web_warten = ww || warten;
      var inst = new WebAssembly.Instance(wasm instanceof WebAssembly.Module ? wasm : new WebAssembly.Module(wasm), importe);
      K.ex = inst.exports;
      for (var q = 0; q < K.ex.web_quellen(); q++) { periode.push(0); naechste.push(Infinity); }
      K.adr = { bild: K.ex.web_bildspeicher(), pina: K.ex.web_pina(), porta: K.ex.web_porta(), ddra: K.ex.web_ddra(),
        portc: K.ex.web_portc(), ddrc: K.ex.web_ddrc(), poti: K.ex.web_poti(), eeprom: K.ex.web_eeprom() };
      return K;
    };
    K.u8 = function () { return new Uint8Array(K.ex.memory.buffer); };
    K.bild = function () { return K.u8().slice(K.adr.bild, K.adr.bild + 1024); };
    K.portc = function () { return K.u8()[K.adr.portc]; };
    K.ddrc = function () { return K.u8()[K.adr.ddrc]; };
    /* Wie sim.py: Ein Taster zieht den Pin nur auf 0, wenn er Eingang mit Pull-up ist */
    K.taste = function (nr, an) {
      var m = K.u8(), b = 1 << nr;
      if ((m[K.adr.ddra] & b) || !(m[K.adr.porta] & b)) return;
      m[K.adr.pina] = an ? m[K.adr.pina] & ~b : m[K.adr.pina] | b;
    };
    K.eeprom = function (neu) { var m = K.u8(); if (neu) m.set(neu.subarray(0, 512), K.adr.eeprom); return m.slice(K.adr.eeprom, K.adr.eeprom + 512); };
    K.fenster = function () {
      var e = K.ex; if (!e.display_draw_get_width) return null;
      var w = e.display_draw_get_width(), h = e.display_draw_get_height();
      return w && h ? { x: e.display_draw_get_x_pos(), y: e.display_draw_get_y_pos(), w: w, h: h } : null;
    };
    K.poti = function (w) { new DataView(K.ex.memory.buffer).setUint16(K.adr.poti, Math.max(0, Math.min(1023, w | 0)), true); };
    return K;
  }
  function absturz(x) {
    var m = (x && x.message) || String(x);
    if (/call stack|stack overflow/i.test(m)) return 'Das Programm ist abgestürzt: zu tiefe Rekursion (Stapel voll).';
    if (/out of bounds/i.test(m)) return 'Das Programm ist abgestürzt: Zugriff außerhalb des Speichers. Oft ist ein Feld überschritten oder die Rekursion zu tief.';
    if (/divide by zero/i.test(m)) return 'Das Programm ist abgestürzt: Division durch 0.';
    if (/unreachable|integer overflow/i.test(m)) return 'Das Programm ist abgestürzt: ' + m;
    return m;
  }

  /* Ablauf ohne Fenster: gleiche Schritte ergeben immer dasselbe Ergebnis */
  function ablauf(wasm, o) {
    o = o || {};
    var bis = o.bis !== undefined ? o.bis : (o.schritte || []).reduce(function (m, s) { return Math.max(m, s.zeit); }, 0);
    var erg = { pruefungen: [] };
    var ereignisse = (o.schritte || []).map(function (s, i) {
      var tun = s.pruefen !== undefined ? function (K) { erg.pruefungen.push({ name: s.pruefen, zeit: K.takte / F_CPU, bild: K.bild(), portc: K.portc() }); }
        : s.taste !== undefined ? function (K) { K.taste(s.taste, s.gedrueckt !== false); }
        : s.poti !== undefined ? function (K) { K.poti(s.poti); } : function () {};
      return { takte: Math.round(s.zeit * F_CPU), nr: i, tun: tun };
    });
    ereignisse.push({ takte: Math.round(bis * F_CPU), nr: 1e9, tun: function (K) { K.aus = true; } });
    ereignisse.sort(function (a, b) { return a.takte - b.takte || a.nr - b.nr; });
    var K = karte(wasm, ereignisse).anlegen();
    if (o.poti !== undefined) K.poti(o.poti);
    try { K.ex.web_init(); if (o.eeprom) K.eeprom(o.eeprom); K.ex.web_start(); }
    catch (x) { if (!(x instanceof Stopp)) erg.fehler = absturz(x); }
    /* Endet main vorher, laufen die Pruefpunkte danach auf dem Endstand */
    while (!erg.fehler && ereignisse.length) { var e = ereignisse.shift(); K.takte = Math.max(K.takte, e.takte); e.tun(K); }
    erg.bild = K.bild(); erg.portc = K.portc(); erg.zeit = K.takte / F_CPU;
    return erg;
  }

  /* Ausprobieren: Echtzeit, bedienbar. Braucht JSPI (Chrome und Edge ab 137). */
  var JSPI = typeof WebAssembly !== 'undefined' && typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function';
  function starten(wasm, o) {
    if (!JSPI) throw new Error('Dieser Browser kann das Programm nicht laufen lassen (JSPI fehlt). Chrome oder Edge ab Version 137 verwenden.');
    o = o || {};
    var tempo = o.tempo || 1, real0 = Date.now(), zuletzt = 0;
    var K = karte(wasm, null, function (K) {
      /* Alle 10 ms virtueller Zeit dem Browser Luft lassen und auf die Echtzeit warten */
      if (K.takte - zuletzt < F_CPU / 100) return undefined;
      zuletzt = K.takte;
      var vor = K.takte / F_CPU * 1000 / tempo - (Date.now() - real0);
      return new Promise(function (r) { setTimeout(r, Math.max(0, vor)); });
    });
    K.anlegen(new WebAssembly.Suspending(function (t) { return K.warten(t); }));
    K.ex.web_init();
    if (o.eeprom) K.eeprom(o.eeprom);
    var fertig = WebAssembly.promising(K.ex.web_start)().then(
      function () { return { beendet: true }; },
      function (x) { return x instanceof Stopp ? { gestoppt: true } : { fehler: absturz(x) }; });
    return {
      taste: K.taste, poti: K.poti, bild: K.bild, portc: K.portc, ddrc: K.ddrc, fenster: K.fenster,
      eeprom: function () { return K.eeprom(); },
      zeit: function () { return K.takte / F_CPU; },
      stopp: function () { K.aus = true; },
      fertig: fertig
    };
  }

  /* ---------- Code-Vervollstaendigung und Parameterhilfe ----------
     Die Liste erzeugt vorschlaege.py aus den megalib-Headern und fake_avr.
     Dazu kommen die Namen, die im Code selbst stehen. */
  var EINTRAEGE = /*@@VORSCHLAEGE@@*/[], NACH_NAME = {};
  EINTRAEGE.forEach(function (e) { NACH_NAME[e.n] = e; });
  var TYP_DER_ART = {
    funktion: 'function', makro: 'function', konstante: 'constant', wert: 'enum', typ: 'type',
    feld: 'property', register: 'variable', bit: 'constant', vektor: 'constant', wort: 'keyword', header: 'text'
  };
  var PRAEPROZESSOR = ['include', 'define', 'ifdef', 'ifndef', 'if', 'elif', 'else', 'endif', 'undef', 'pragma'];

  function offset(code, zeile, spalte) {
    var o = 0;
    for (var z = 1; z < zeile; z++) { var n = code.indexOf('\n', o); if (n < 0) return code.length; o = n + 1; }
    return Math.min(code.length, o + spalte);
  }
  /* Code ohne Kommentare und Text-/Zeichenkonstanten, Laenge und Zeilen bleiben gleich */
  function ohneText(code) {
    return code.replace(/\/\*[\s\S]*?(\*\/|$)|\/\/[^\n]*|"(\\.|[^"\\\n])*("|$)|'(\\.|[^'\\\n])*('|$)/gm,
      function (m) { return m.replace(/[^\n]/g, ' '); });
  }
  /* Parameterliste aus einer Signatur wie "void f(uint8_t x, bool b)" */
  function parameter(sig) {
    var a = sig.indexOf('('), b = sig.lastIndexOf(')');
    if (a < 0 || b < a) return null;
    var innen = sig.slice(a + 1, b).trim(), teile = [], tiefe = 0, start = 0;
    if (!innen || innen === 'void') return [];
    for (var i = 0; i < innen.length; i++) {
      var c = innen[i];
      if (c === '(' || c === '[' || c === '{') tiefe++;
      else if (c === ')' || c === ']' || c === '}') tiefe--;
      else if (c === ',' && !tiefe) { teile.push(innen.slice(start, i).trim()); start = i + 1; }
    }
    teile.push(innen.slice(start).trim());
    return teile;
  }
  /* Funktionen und Makros mit Parametern, die im eigenen Code definiert oder deklariert sind */
  function eigeneFunktionen(rein) {
    var f = {}, m, re = /^[ \t]*(?:#define[ \t]+(\w+)\(([^)\n]*)\)|((?:[A-Za-z_]\w*[\s*]+)+?)([A-Za-z_]\w*)[ \t]*\(([^()]*)\)[ \t\n]*[{;])/gm;
    while ((m = re.exec(rein))) {
      if (m[1]) f[m[1]] = { n: m[1], a: 'makro', s: m[1] + '(' + m[2] + ')' };
      else if (!/^(if|while|for|switch|return|sizeof|else)$/.test(m[4]) && !/\b(return|else)\b/.test(m[3]))
        f[m[4]] = { n: m[4], a: 'funktion', s: m[3].replace(/\s+/g, ' ').trim() + ' ' + m[4] + '(' + m[5].replace(/\s+/g, ' ').trim() + ')' };
    }
    return f;
  }

  /* Vorschlaege an der Stelle (zeile ab 1, spalte ab 0).
     -> [[name, typ, detail, info]], typ wie bei CodeMirror (function, constant, keyword, ...) */
  /* Was die uebrigen Dateien des Projekts beitragen: Funktionen und Makros aus allen,
     weitere Namen nur aus Headern (eine Bild-Tabelle in einer .c soll die Liste nicht fuellen) */
  function ausAnderen(dateien) {
    var funktionen = {}, namen = [];
    Object.keys(dateien || {}).forEach(function (d) {
      if (!/\.[ch]$/.test(d) || typeof dateien[d] !== 'string') return;
      var rein = ohneText(dateien[d]), f = eigeneFunktionen(rein), kurz = d.split('/').pop();
      Object.keys(f).forEach(function (n) { if (!funktionen[n] || /\.h$/.test(d)) { f[n].b = 'aus ' + kurz; funktionen[n] = f[n]; } });
      if (/\.h$/.test(d)) {
        /* ohne Include-Waechter (TRAFFIC_RACER_H_) und ohne die Pfade der #include-Zeilen */
        var m, re = /\b[A-Za-z_]\w{2,}\b/g, ohneInclude = rein.replace(/^\s*#\s*include.*$/gm, '');
        while ((m = re.exec(ohneInclude))) if (!/^_*[A-Z0-9_]+_H_*$/.test(m[0])) namen.push([m[0], kurz]);
      }
    });
    return { funktionen: funktionen, namen: namen };
  }
  function vorschlagListe(code, zeile, spalte, dateien) {
    var pos = offset(code, zeile, spalte), rein = ohneText(code);
    var zeilenAnfang = code.lastIndexOf('\n', pos - 1) + 1, vorher = code.slice(zeilenAnfang, pos);
    /* megalib liegt im Projekt: #include "megalib/...", avr-libc und C-Bibliothek mit < > */
    var inc = /^\s*#\s*include\s*([<"])[\w./]*$/.exec(vorher);
    if (inc) return EINTRAEGE.filter(function (e) { return e.a === 'header' && (inc[1] === '"') === eigenerHeader(e.n); })
      .map(function (e) { return [e.n, 'text', '', '']; });
    if (/^\s*#\s*\w*$/.test(vorher)) return PRAEPROZESSOR.map(function (w) { return [w, 'keyword', '', '']; });
    if (rein[pos - 1] !== code[pos - 1] && /\S/.test(code[pos - 1] || '')) return [];   /* in Kommentar oder Text */
    var wort = /[A-Za-z_]\w*$/.exec(vorher), anfang = wort ? wort[0] : '';
    var vor = vorher.slice(0, vorher.length - anfang.length);
    var klein = anfang.toLowerCase(), passt = function (n) { return !klein || n.toLowerCase().indexOf(klein) === 0; };
    if (/(\.|->)\s*$/.test(vor))
      return EINTRAEGE.filter(function (e) { return e.a === 'feld' && passt(e.n); }).map(eintragZeile);

    var aus = [], drin = {};
    EINTRAEGE.forEach(function (e) { if (e.a !== 'header' && e.a !== 'feld' && passt(e.n)) { drin[e.n] = 1; aus.push(eintragZeile(e)); } });
    var eigen = eigeneFunktionen(rein), andere = ausAnderen(dateien);
    Object.keys(eigen).forEach(function (n) { if (!drin[n] && passt(n)) { drin[n] = 1; aus.push(eintragZeile(eigen[n])); } });
    Object.keys(andere.funktionen).forEach(function (n) { if (!drin[n] && passt(n)) { drin[n] = 1; aus.push(eintragZeile(andere.funktionen[n])); } });
    /* uebrige Namen aus dem Code, aber nicht das Wort, an dem gerade getippt wird */
    var re = /\b[A-Za-z_]\w{2,}\b/g, m;
    while ((m = re.exec(rein))) {
      var n = m[0];
      if (drin[n] || !passt(n) || (m.index + n.length === pos)) continue;
      drin[n] = 1; aus.push([n, 'variable', '', '']);
    }
    andere.namen.forEach(function (x) { if (!drin[x[0]] && passt(x[0])) { drin[x[0]] = 1; aus.push([x[0], 'variable', '', 'aus ' + x[1]]); } });
    return aus;
  }
  function eintragZeile(e) {
    var info = [e.b, e.h && e.a !== 'wort' ? includeZeile(e.h) : ''].filter(Boolean).join('\n');
    return [e.n, TYP_DER_ART[e.a] || 'variable', e.s || '', info];
  }
  function eigenerHeader(h) { return h.indexOf('megalib/') === 0; }
  function includeZeile(h) { return '#include ' + (eigenerHeader(h) ? '"' + h + '"' : '<' + h + '>'); }

  /* Steht die Stelle in den Klammern eines Aufrufs, dessen Parameter bekannt sind?
     -> { name, params: [text], aktiv, beschreibung: [text], info } oder null */
  function signaturAn(code, zeile, spalte, dateien) {
    var pos = offset(code, zeile, spalte), rein = ohneText(code), tiefe = 0, kommas = 0;
    for (var i = pos - 1; i >= 0; i--) {
      var c = rein[i];
      if (c === ')' || c === ']') tiefe++;
      else if (c === '[' ) { if (tiefe) tiefe--; else return null; }
      else if (c === ',' && !tiefe) kommas++;
      else if (c === ';' || c === '{' || c === '}') return null;
      else if (c === '(') {
        if (tiefe) { tiefe--; continue; }
        var m = /([A-Za-z_]\w*)\s*$/.exec(rein.slice(Math.max(0, i - 80), i));
        if (!m || /^(if|while|for|switch|return|sizeof)$/.test(m[1])) return null;
        var e = NACH_NAME[m[1]] && NACH_NAME[m[1]].s ? NACH_NAME[m[1]] : eigeneFunktionen(rein)[m[1]] || ausAnderen(dateien).funktionen[m[1]];
        var params = e && parameter(e.s);
        if (!params) return null;
        var doku = {};
        (e.p || []).forEach(function (p) { doku[p[0]] = p[1]; });
        return {
          name: e.n, params: params, aktiv: params.length ? Math.min(kommas, params.length - 1) : -1,
          beschreibung: params.map(function (p) { var n = /(\w+)\s*(\[\s*\w*\s*\])?$/.exec(p); return (n && doku[n[1]]) || ''; }),
          info: e.b || ''
        };
      }
    }
    return null;
  }

  var API = {
    version: VERSION, megalib: MEGALIB, jspi: JSPI,
    uebersetzen: uebersetzen, ablauf: ablauf, starten: starten,
    /* Fuer Editoren (Schnittstelle wie in SMUE): Promise, zeile ab 1, spalte ab 0,
       dateien = die uebrigen Dateien des Projekts { name: text } (darf fehlen) */
    vorschlag: function (code, zeile, spalte, dateien) { return Promise.resolve(vorschlagListe(code, zeile, spalte, dateien)); },
    signatur: function (code, zeile, spalte, dateien) { return Promise.resolve(signaturAn(code, zeile, spalte, dateien)); },
    eintraege: EINTRAEGE,
    pixel: function (bild, x, y) { return (bild[(y >> 3) * 128 + x] >> (y & 7)) & 1; }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  (typeof globalThis !== 'undefined' ? globalThis : window).MEGASIM = API;
})();
