// Tests fuer den Browser-Simulator, laufen in Node ohne weitere Pakete:
//     node megasim/web/tests/test_web.js [dist/megasim-web.js]
// Vorher bauen: python3 megasim/web/bau.py
//
// 1. Jedes Doku-Beispiel uebersetzen, laufen lassen und mit dem Bild vergleichen,
//    das megasim fuer die Doku erzeugt hat (docs/bilder). megasim laeuft in
//    Echtzeit, der Browser-Simulator in virtueller Zeit. Passt das Bild nicht
//    genau zum angegebenen Zeitpunkt, muss es zu einem spaeteren passen:
//    Dann zeichnet er gleich und nur die Zeit laeuft anders.
// 2. Tasten, Poti, Timer, ADC-Interrupt, EEPROM und Fehlerfaelle mit kleinen Programmen.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const WURZEL = path.resolve(__dirname, '../../..');
const M = require(path.resolve(process.argv[2] || path.join(__dirname, '../dist/megasim-web.js')));

let fehler = 0, gesamt = 0;
function pruefe(name, ok, info) {
  gesamt++; if (!ok) fehler++;
  console.log((ok ? '  ok   ' : '  FEHL ') + name + (info ? '  ' + info : ''));
}

/* ---------- PNG lesen (8 Bit, RGB oder RGBA), ohne Pakete ---------- */
function png(datei) {
  const b = fs.readFileSync(datei); let o = 8, w, h, typ; const idat = [];
  while (o < b.length) {
    const len = b.readUInt32BE(o), art = b.toString('ascii', o + 4, o + 8), d = b.subarray(o + 8, o + 8 + len);
    if (art === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); typ = d[9]; if (d[8] !== 8) throw new Error('nur 8 Bit'); }
    if (art === 'IDAT') idat.push(d);
    o += 12 + len;
  }
  const bpp = typ === 6 ? 4 : 3, roh = zlib.inflateSync(Buffer.concat(idat)), zeile = w * bpp, px = Buffer.alloc(h * zeile);
  for (let y = 0; y < h; y++) {
    const f = roh[y * (zeile + 1)], q = roh.subarray(y * (zeile + 1) + 1, (y + 1) * (zeile + 1));
    for (let x = 0; x < zeile; x++) {
      const a = x >= bpp ? px[y * zeile + x - bpp] : 0, o2 = y ? px[(y - 1) * zeile + x] : 0, c = y && x >= bpp ? px[(y - 1) * zeile + x - bpp] : 0;
      let v = q[x];
      if (f === 1) v += a; else if (f === 2) v += o2; else if (f === 3) v += (a + o2) >> 1;
      else if (f === 4) { const p = a + o2 - c, pa = Math.abs(p - a), pb = Math.abs(p - o2), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? o2 : c; }
      px[y * zeile + x] = v & 255;
    }
  }
  return { w, h, an: (x, y) => { const i = y * zeile + x * bpp; return px[i] + px[i + 1] > 200; } };   // gruen oder orange = Pixel an
}
function abweichung(bild, ref) {
  const s = ref.w / 128; let d = 0;
  for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) d += ref.an(x * s + (s >> 1), y * s + (s >> 1)) !== !!M.pixel(bild, x, y);
  return d;
}

/* ---------- 1. Doku-Beispiele gegen megasim ---------- */
console.log(`megasim-web ${M.version}, megalib ${M.megalib}`);
console.log('\n# Doku-Beispiele gegen die Bilder aus megasim');
const ZUFALL = new Set(['random_uint8_range']);        // megasim startet den Zufall mit der Uhrzeit
const BSP = path.join(WURZEL, 'docs/beispiele'), BILDER = path.join(WURZEL, 'docs/bilder');
for (const f of fs.readdirSync(BSP).filter(f => f.endsWith('.c')).sort()) {
  const n = f.slice(0, -2), code = fs.readFileSync(path.join(BSP, f), 'utf8');
  const r = M.uebersetzen({ 'main.c': code });
  if (!r.ok) { pruefe(n, false, 'übersetzt nicht: ' + r.fehler.split('\n')[0]); continue; }
  const kopf = /^\/\/\s*bild:\s*([\d.]+)s/m.exec(code), png_ = path.join(BILDER, n + '.png');
  if (!kopf || !fs.existsSync(png_)) { const e = M.ablauf(r.wasm, { bis: 1 }); pruefe(n, !e.fehler, 'ohne Bild, läuft ' + (e.fehler || '1 s')); continue; }
  const t = Number(kopf[1]), ref = png(png_);
  if (ZUFALL.has(n)) { const e = M.ablauf(r.wasm, { bis: t }); pruefe(n, !e.fehler, 'Zufall, nur übersetzt und gelaufen'); continue; }
  const schritte = [{ zeit: t, pruefen: 'genau' }];
  for (let z = t; z <= t + 2.5; z += 0.005) schritte.push({ zeit: z, pruefen: z.toFixed(3) });
  const e = M.ablauf(r.wasm, { schritte });
  if (e.fehler) { pruefe(n, false, e.fehler); continue; }
  const genau = abweichung(e.pruefungen[0].bild, ref);
  const spaeter = genau ? e.pruefungen.slice(1).find(p => abweichung(p.bild, ref) === 0) : null;
  pruefe(n, genau === 0 || !!spaeter, genau === 0 ? 'pixelgleich bei ' + t + ' s' : spaeter ? 'pixelgleich bei ' + spaeter.name + ' s statt ' + t + ' s' : genau + ' Pixel anders');
}

/* ---------- 2. Kleine Programme ---------- */
const KOPF = '#include <avr/io.h>\n#include <avr/interrupt.h>\n#include <avr/eeprom.h>\n#include <avr/pgmspace.h>\n#include <util/delay.h>\n#include "megalib/display/display_draw.h"\n';
function bau(code) { const r = M.uebersetzen({ 'main.c': KOPF + code }); if (!r.ok) throw new Error(r.fehler); return r.wasm; }
function fall(name, fn) { try { fn(); } catch (x) { pruefe(name, false, 'Abbruch: ' + x.message.split('\n')[0]); } }
const leuchtet = b => b.reduce((s, x) => { for (; x; x &= x - 1) s++; return s; }, 0);

console.log('\n# Tasten, Poti, Timer, EEPROM');
fall('Taste S0 drücken und loslassen', () => {
  const w = bau(`int main(void){ DDRA &= (uint8_t)~0x0F; PORTA |= 0x0F; display_draw_init(128,64,0,0); while(1){ display_clear_rect(0,0,128,64,true);
    if(!(PINA & 1)) display_draw_string_P(0,0,PSTR("S0"),FONT_SIZE_2X); display_draw_show(); _delay_ms(10);} }`);
  const e = M.ablauf(w, { schritte: [{ zeit: 0.2, pruefen: 'vor' }, { zeit: 0.3, taste: 0, gedrueckt: true }, { zeit: 0.5, pruefen: 'gedrueckt' }, { zeit: 0.6, taste: 0, gedrueckt: false }, { zeit: 0.8, pruefen: 'los' }] });
  const n = e.pruefungen.map(p => leuchtet(p.bild));
  pruefe('Taste S0 drücken und loslassen', n[0] === 0 && n[1] > 50 && n[2] === 0, n.join(' -> ') + ' Pixel');
});
fall('Taste ohne Pull-up wirkt nicht (wie megasim)', () => {
  const w = bau(`int main(void){ DDRC = 0xFF; while(1){ PORTC = PINA; _delay_ms(5);} }`);
  const e = M.ablauf(w, { schritte: [{ zeit: 0.1, taste: 0, gedrueckt: true }, { zeit: 0.2, pruefen: 'x' }] });
  pruefe('Taste ohne Pull-up wirkt nicht (wie megasim)', e.pruefungen[0].portc === 0xFF, 'PINA = ' + e.pruefungen[0].portc);
});
fall('EEPROM-Inhalt mitgeben (Reset)', () => {
  const w = bau(`int main(void){ DDRC = 0xFF; uint8_t n = eeprom_read_byte((uint8_t *)0); eeprom_write_byte((uint8_t *)0, n + 1); PORTC = n; while(1){ _delay_ms(10);} }`);
  const ee = new Uint8Array(512).fill(0xFF); ee[0] = 41;
  pruefe('EEPROM-Inhalt mitgeben (Reset)', M.ablauf(w, { bis: 0.05 }).portc === 0xFF && M.ablauf(w, { bis: 0.05, eeprom: ee }).portc === 41);
});
fall('Poti über ADC an PORTC', () => {
  const w = bau(`int main(void){ DDRC = 0xFF; ADMUX = 5; while(1){ ADCSRA = (1<<ADEN)|(1<<ADSC); while(ADCSRA & (1<<ADSC)); PORTC = (uint8_t)(ADCW >> 2); _delay_ms(5);} }`);
  const e = M.ablauf(w, { poti: 100, schritte: [{ zeit: 0.1, pruefen: 'a' }, { zeit: 0.2, poti: 1023 }, { zeit: 0.3, pruefen: 'b' }] });
  pruefe('Poti über ADC an PORTC', e.pruefungen[0].portc === 25 && e.pruefungen[1].portc === 255, e.pruefungen.map(p => p.portc).join(', '));
});
fall('ADC mit Interrupt (ADIE)', () => {
  const w = bau(`volatile uint8_t n; ISR(ADC_vect){ n++; PORTC = n; ADCSRA |= (1<<ADSC); }
    int main(void){ DDRC = 0xFF; ADMUX = 5; ADCSRA = (1<<ADEN)|(1<<ADIE)|(1<<ADSC); sei(); while(1){ _delay_ms(1);} }`);
  const e = M.ablauf(w, { bis: 0.1 });
  pruefe('ADC mit Interrupt (ADIE)', e.portc > 50, 'ADC_vect ' + e.portc + ' Mal in 0,1 s');
});
const timer = (name, init, isr, soll) => fall(name, () => {
  const w = bau(`volatile uint16_t n; ISR(${isr}){ n++; } int main(void){ DDRC = 0xFF; ${init} sei(); while(1){ PORTC = (uint8_t)n; } }`);
  const e = M.ablauf(w, { bis: 1 }), ist = e.portc;
  pruefe(name, Math.abs(((ist - soll) % 256 + 256) % 256) <= 1 || Math.abs(ist - soll) <= 1, `${ist} (erwartet ${soll} & 0xFF)`);
});
timer('Timer0 Überlauf, Teiler 64', 'TCCR0 = (1<<CS01)|(1<<CS00); TIMSK |= (1<<TOIE0);', 'TIMER0_OVF_vect', Math.floor(12e6 / (256 * 64)) & 255);
timer('Timer1 COMPB, 1 ms', 'OCR1A = 11999; TCCR1B = (1<<WGM12)|(1<<CS10); TIMSK |= (1<<OCIE1B);', 'TIMER1_COMPB_vect', 1000 & 255);
// TIMER1_COMPA_vect (Sprites) und TIMER2_COMP_vect (Ton) belegt die megalib, wie in megasim und auf der Karte
timer('Timer2 Überlauf, Teiler 64', 'TCCR2 = (1<<CS22); TIMSK |= (1<<TOIE2);', 'TIMER2_OVF_vect', Math.floor(12e6 / (256 * 64)) & 255);
timer('Timer0 Compare (CTC), Teiler 8', 'OCR0 = 149; TCCR0 = (1<<WGM01)|(1<<CS01); TIMSK |= (1<<OCIE0);', 'TIMER0_COMP_vect', Math.floor(12e6 / (150 * 8)) & 255);
fall('EEPROM schreiben und lesen', () => {
  const w = bau(`uint8_t EEMEM zelle; int main(void){ DDRC = 0xFF; eeprom_write_byte(&zelle, 0xA5); PORTC = eeprom_read_byte(&zelle); while(1){ _delay_ms(10);} }`);
  pruefe('EEPROM schreiben und lesen', M.ablauf(w, { bis: 0.05 }).portc === 0xA5);
});

console.log('\n# Grenzfälle');
fall('Endlosschleife ohne _delay_ms endet zur Zeit', () => {
  const t0 = Date.now(), e = M.ablauf(bau('int main(void){ volatile uint32_t x = 0; while(1){ x++; } }'), { bis: 2 });
  pruefe('Endlosschleife ohne _delay_ms endet zur Zeit', !e.fehler && Math.abs(e.zeit - 2) < 1e-6, `${e.zeit} s virtuell in ${Date.now() - t0} ms`);
});
fall('Warten auf ein Flag der ISR: while (!flag);', () => {
  const w = bau(`volatile uint8_t flag; ISR(TIMER1_COMPB_vect){ flag = 1; } int main(void){ DDRC = 0xFF;
    OCR1A = 11999; TCCR1B = (1<<WGM12)|(1<<CS10); TIMSK |= (1<<OCIE1B); sei(); uint8_t k = 0; while(1){ while(!flag); flag = 0; PORTC = ++k; } }`);
  pruefe('Warten auf ein Flag der ISR: while (!flag);', M.ablauf(w, { bis: 0.1 }).portc >= 99);
});
fall('Gleicher Ablauf, gleiches Ergebnis', () => {
  const r = M.uebersetzen({ 'main.c': fs.readFileSync(path.join(BSP, 'sprites_auto.c'), 'utf8') });
  const a = M.ablauf(r.wasm, { bis: 1.7 }), b = M.ablauf(r.wasm, { bis: 1.7 });
  pruefe('Gleicher Ablauf, gleiches Ergebnis', Buffer.compare(Buffer.from(a.bild), Buffer.from(b.bild)) === 0);
});
fall('main endet: Prüfpunkte danach sehen den Endstand', () => {
  const e = M.ablauf(bau('int main(void){ DDRC = 0xFF; PORTC = 7; return 0; }'), { schritte: [{ zeit: 0.5, pruefen: 'x' }] });
  pruefe('main endet: Prüfpunkte danach sehen den Endstand', !e.fehler && e.pruefungen[0].portc === 7);
});
fall('Übersetzungsfehler mit Zeile', () => {
  const r = M.uebersetzen({ 'main.c': 'int main(void)\n{\n  int x = ;\n}\n' });
  pruefe('Übersetzungsfehler mit Zeile', !r.ok && r.meldungen[0] && r.meldungen[0].datei === 'main.c' && r.meldungen[0].zeile === 3, JSON.stringify(r.meldungen[0]));
});
fall('Unbekannte Funktion meldet der Linker', () => {
  const r = M.uebersetzen({ 'main.c': 'void gibtsnicht(void);\nint main(void){ gibtsnicht(); return 0; }\n' });
  pruefe('Unbekannte Funktion meldet der Linker', !r.ok && /gibtsnicht/.test(r.fehler), r.fehler);
});
fall('Ohne main', () => { const r = M.uebersetzen({ 'main.c': 'int f(void){ return 1; }\n' }); pruefe('Ohne main', !r.ok && /main/.test(r.fehler), r.fehler); });
fall('Endlose Rekursion: Absturz statt Hänger', () => {
  const e = M.ablauf(bau('int f(int n){ volatile int a[64]; a[0] = n; return f(n + 1) + a[0]; } int main(void){ return f(0); }'), { bis: 1 });
  pruefe('Endlose Rekursion: Absturz statt Hänger', !!e.fehler, e.fehler);
});

/* ---------- Demos aus megalib/demos: Projekte mit mehreren Dateien ---------- */
console.log('\n# Demos (mehrere Dateien)');
const DEMOS = JSON.parse(fs.readFileSync(path.join(path.dirname(require.resolve(path.resolve(process.argv[2] || path.join(__dirname, '../dist/megasim-web.js')))), 'demos.json'), 'utf8'));
pruefe('Demos eingepackt', DEMOS.traffic_racer && Object.keys(DEMOS.traffic_racer.dateien).length >= 5, Object.keys(DEMOS).join(', '));
Object.keys(DEMOS).forEach(n => fall('Demo ' + n, () => {
  const r = M.uebersetzen(DEMOS[n].dateien);
  if (!r.ok) return pruefe('Demo ' + n, false, r.fehler.split('\n')[0]);
  const e = M.ablauf(r.wasm, { bis: 2 });
  pruefe('Demo ' + n, !e.fehler && leuchtet(e.bild) > 50, (e.fehler || leuchtet(e.bild) + ' Pixel nach 2 s') + ', ' + Object.keys(DEMOS[n].dateien).length + ' Dateien');
}));
fall('Fehler in einer anderen Datei nennt die Datei', () => {
  const d = Object.assign({}, DEMOS.traffic_racer.dateien), n = 'demos/traffic_racer/traffic_racer.c';
  d[n] = d[n].replace(/\n?$/, '\nint kaputt = ;\n');
  const zeile = d[n].split('\n').length - 1, r = M.uebersetzen(d);
  pruefe('Fehler in einer anderen Datei nennt die Datei', !r.ok && r.meldungen.length && r.meldungen[0].datei === n && r.meldungen[0].zeile === zeile, JSON.stringify(r.meldungen[0]));
});

/* ---------- Code-Vervollstaendigung und Parameterhilfe ---------- */
console.log('\n# Vorschläge und Parameterhilfe');
fall('Jeden Vorschlag gibt es wirklich', () => {
  /* Alle Header einbinden und jeden Namen verwenden: Einen Namen, den es nicht (mehr) gibt, meldet der Compiler */
  const E = M.eintraege, art = a => E.filter(e => e.a === a).map(e => e.n);
  const code = art('header').map(h => h.startsWith('megalib/') ? `#include "${h}"` : `#include <${h}>`).join('\n') + '\nint main(void)\n{\n'
    + art('funktion').map(n => `\t(void)&${n};`).join('\n') + '\n'
    + [...art('register'), ...art('bit'), ...art('konstante'), ...art('wert')].map(n => `\t(void)(${n});`).join('\n') + '\n'
    + art('typ').map((n, i) => `\t${n} *t${i} = 0; (void)t${i};`).join('\n') + '\n\treturn 0;\n}\n';
  const r = M.uebersetzen({ 'main.c': code });
  pruefe('Jeden Vorschlag gibt es wirklich', r.ok, r.ok ? E.length + ' Einträge' : r.fehler.split('\n').slice(0, 3).join(' / '));
});
async function vorschlaege() {
  const code = 'static uint8_t zaehler;\nvoid zeichne_ball(uint8_t x, uint8_t y) { }\nint main(void)\n{\n\tdisplay_draw_rect(1, 2, \n\tFONT_SIZE_\n\tzei\n\t// disp\n\tADCSRA |= (1 << ADS\n}\n';
  const z = code.split('\n'), am = zeile => [code, zeile, z[zeile - 1].length];
  const namen = async zeile => (await M.vorschlag(...am(zeile))).map(v => v[0]);
  let n = await namen(6);
  pruefe('Vorschlag: Enum-Werte der megalib', n.includes('FONT_SIZE_2X') && n.every(x => /^FONT_SIZE_/i.test(x)), n.join(' '));
  n = await namen(7);
  pruefe('Vorschlag: eigene Funktion', n.includes('zeichne_ball'), n.join(' '));
  pruefe('Vorschlag: nicht im Kommentar', (await namen(8)).length === 0);
  n = await namen(9);
  pruefe('Vorschlag: Bit eines Registers', n.includes('ADSC'), n.join(' '));
  const d = (await M.vorschlag(...am(9))).find(v => v[0] === 'ADSC');
  pruefe('Vorschlag mit Beschreibung und Header', /Wandlung/.test(d[3]) && /avr\/io\.h/.test(d[3]), d[3].replace('\n', ' · '));
  n = (await M.vorschlag('#include <', 1, 10)).map(v => v[0]);
  const m = (await M.vorschlag('#include "meg', 1, 13)).map(v => v[0]);
  pruefe('Vorschlag: Header nach #include < bzw. "', n.includes('util/delay.h') && !n.some(h => h.startsWith('megalib/'))
    && m.includes('megalib/display/display_draw.h') && !m.includes('util/delay.h'), `< ${n.length}, " ${m.length}`);
  let s = await M.signatur(...am(5));
  pruefe('Parameterhilfe: megalib mit Beschreibung', s && s.name === 'display_draw_rect' && s.aktiv === 2 && /Breite/.test(s.beschreibung[2]), s && s.params[s.aktiv] + ': ' + s.beschreibung[s.aktiv]);
  s = await M.signatur('void f(int a, int b);\nint main(void){ f(g(1, 2), ', 2, 26);
  pruefe('Parameterhilfe: eigene Funktion, verschachtelt', s && s.name === 'f' && s.aktiv === 1, JSON.stringify(s));
  pruefe('Parameterhilfe: nicht bei if (', await M.signatur('if (a', 1, 5) === null);

  /* Mehrere Dateien: was in den anderen steht, kennt auch die gerade bearbeitete */
  const andere = { 'spiel/spiel.h': '#ifndef SPIEL_H_\n#define SPIEL_H_\n#include <stdint.h>\nvoid spiel_zeichnen(uint8_t x, uint8_t y, uint8_t farbe);\nextern uint8_t spiel_punkte;\n#endif\n',
    'spiel/spiel.c': '#include "spiel.h"\nuint8_t spiel_punkte;\nvoid spiel_zeichnen(uint8_t x, uint8_t y, uint8_t farbe) { }\nstatic const uint8_t tabelle_gross[] = { 1, 2 };\n' };
  const v = await M.vorschlag('int main(void)\n{\n\tspiel_', 3, 7, andere), vn = v.map(x => x[0]);
  pruefe('Vorschlag aus anderen Dateien', vn.includes('spiel_zeichnen') && vn.includes('spiel_punkte') && !vn.includes('SPIEL_H_'),
    v.map(x => x[0] + (x[3] ? ' (' + x[3] + ')' : '')).join(', '));
  pruefe('Namen aus .c-Dateien nur als Funktionen', !(await M.vorschlag('tab', 1, 3, andere)).some(x => x[0] === 'tabelle_gross'));
  s = await M.signatur('int main(void){ spiel_zeichnen(1, ', 1, 34, andere);
  pruefe('Parameterhilfe aus anderer Datei', s && s.name === 'spiel_zeichnen' && s.aktiv === 1 && s.params[1] === 'uint8_t y', JSON.stringify(s && s.params));
}

vorschlaege().catch(x => pruefe('Vorschläge', false, 'Abbruch: ' + x.message)).then(() => {
  console.log(`\n${gesamt} Tests, ${gesamt - fehler} bestanden, ${fehler} fehlgeschlagen`);
  process.exit(fehler ? 1 : 0);
});
