// Testet dist/megasim-web.html in Chrome und Edge (Ausprobieren mit JSPI, Bedienung wie megasim).
// Braucht Playwright, das MegaKit nicht mitbringt:
//     npm install --no-save playwright        (einmal, irgendwo)
//     PLAYWRIGHT=<Pfad zu node_modules/playwright> node megasim/web/tests/test_browser.js [bildordner]
// Ohne installierten Chrome bzw. Edge wird der jeweilige Browser uebersprungen.
// Mit bildordner wird je Browser ein Bildschirmfoto des Simulators abgelegt.
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const SEITE = 'file:///' + path.resolve(__dirname, '../dist/megasim-web.html').split(path.sep).join('/');
const BILDER = process.argv[2];
const warte = ms => new Promise(r => setTimeout(r, ms));

// Taster (mit Pull-up wie auf der Karte), Poti an PORTC, Zaehler im EEPROM fuer den Reset
const PROGRAMM = `#include <avr/io.h>
#include <avr/eeprom.h>
#include <avr/pgmspace.h>
#include <util/delay.h>
#include "megalib/display/display_draw.h"
int main(void)
{
	DDRA &= (uint8_t)~0x0F;
	PORTA |= 0x0F;
	DDRC = 0xFF;
	ADMUX = 5;
	uint8_t starts = eeprom_read_byte((uint8_t *)0) + 1;
	eeprom_write_byte((uint8_t *)0, starts);
	display_draw_init(96, 48, 16, 8);
	while (1)
	{
		display_clear_rect(0, 0, 96, 48, true);
		display_draw_rect(0, 0, 96, 48, false);
		if (!(PINA & (1 << 0))) display_draw_string_P(4, 4, PSTR("S0"), FONT_SIZE_2X);
		display_draw_printf_P(4, 36, FONT_SIZE_1X, PSTR("START %u"), starts);
		ADCSRA = (1 << ADEN) | (1 << ADSC);
		while (ADCSRA & (1 << ADSC));
		PORTC = (uint8_t)(ADCW >> 2);
		display_draw_show();
		_delay_ms(20);
	}
}`;

const pixel = p => p.evaluate(() => window.__lauf.bild().reduce((s, x) => { for (; x; x &= x - 1) s++; return s; }, 0));
const farbe = (p, x, y) => p.evaluate(([x, y]) => { const d = window.devicePixelRatio || 1; return Array.from(document.getElementById('sim').getContext('2d').getImageData(x * d, y * d, 1, 1).data.slice(0, 3)).join(','); }, [x, y]);
async function starte(p, code) {
  await p.evaluate(c => { window.__ergebnis = null; window.__editor.setzen(c); }, code);
  await p.click('#start');
  await p.waitForFunction(() => window.__ergebnis, null, { timeout: 30000 });
  return p.evaluate(() => ({ ok: window.__ergebnis.ok, ms: window.__ergebnis.ms, meldung: document.getElementById('meldung').textContent }));
}

(async () => {
  let fehler = 0;
  const pruefe = (z, name, ok, info) => { if (!ok) fehler++; z.push((ok ? 'ok ' : 'FEHL ') + name + (info !== undefined ? ' ' + info : '')); };
  for (const kanal of ['chrome', 'msedge']) {
    const z = [];
    let br;
    try { br = await chromium.launch({ channel: kanal }); } catch (e) { console.log(kanal + ': nicht installiert, übersprungen'); continue; }
    try {
      const p = await br.newPage({ viewport: { width: 1200, height: 900 } }), seitenfehler = [];
      p.on('pageerror', e => seitenfehler.push(e.message));
      await p.goto(SEITE);
      pruefe(z, 'JSPI', await p.evaluate(() => MEGASIM.jspi));
      pruefe(z, '21 Beispiele und 5 Demos', await p.locator('#beispiel optgroup:first-child option').count() === 21 && await p.locator('#beispiel optgroup:last-child option').count() === 5);
      pruefe(z, 'ein Beispiel: keine Reiter', await p.locator('#reiter').isHidden());
      await p.selectOption('#beispiel', 'display_draw_sprite_collides');
      const u = await starte(p, await p.evaluate(() => window.__editor.text()));
      pruefe(z, 'übersetzt', u.ok, u.ms + ' ms');
      await warte(2600);
      pruefe(z, 'Treffer-Bild', await pixel(p) === 314, await pixel(p));
      pruefe(z, 'Rand blau', await farbe(p, 1, 1) === '30,80,220');

      await starte(p, PROGRAMM); await warte(500);
      const sim = p.locator('#sim');
      pruefe(z, 'Zeichenfläche abgehoben', await farbe(p, 4 + 20 * 4 + 1, 4 + 12 * 4 + 1) === '10,22,10' && await farbe(p, 4 + 2, 4 + 2) === '5,12,5');
      const vor = await pixel(p);
      await p.keyboard.down('1'); await warte(300); const mit = await pixel(p);
      pruefe(z, 'Taster S0 leuchtet im Panel', await farbe(p, 324 + 3 * 48 + 2, 264 + 21 + 2) === '255,80,80');
      await p.keyboard.up('1'); await warte(300); const nach = await pixel(p);
      pruefe(z, 'Taste S0', mit > vor && nach === vor, `${vor}/${mit}/${nach}`);
      await sim.click({ position: { x: 96 + 413, y: 264 + 76 + 7 } }); await warte(300);
      pruefe(z, 'Poti per Klick: LED L7 an', await farbe(p, 10, 264 + 35) === '255,50,50');
      await sim.click({ position: { x: 96 + 2, y: 264 + 76 + 7 } }); await warte(300);
      pruefe(z, 'Poti auf 0: LED L7 aus', await farbe(p, 10, 264 + 35) === '60,60,60');
      if (BILDER) await sim.screenshot({ path: path.join(BILDER, kanal + '.png') });
      const zeitVor = await p.evaluate(() => window.__lauf.zeit()), eeVor = await p.evaluate(() => window.__lauf.eeprom()[0]);
      await p.keyboard.press('r'); await warte(400);
      const zeitNach = await p.evaluate(() => window.__lauf.zeit());
      const ee = await p.evaluate(() => window.__lauf.eeprom()[0]);
      pruefe(z, 'Reset mit R, EEPROM bleibt', zeitNach < zeitVor && ee === ((eeVor + 1) & 255), `Zeit ${zeitVor.toFixed(2)} -> ${zeitNach.toFixed(2)} s, Zähler im EEPROM ${eeVor} -> ${ee}`);
      await p.click('#stopp'); await warte(200);
      pruefe(z, 'Stopp', await p.evaluate(() => window.__lauf === null));
      const f = await starte(p, 'int main(void) { int x = ; }');
      pruefe(z, 'Fehlermeldung', !f.ok && /main\.c\(1\)/.test(f.meldung));
      /* Editor: Farben, Vorschlaege, Parameterhilfe, Fehler beim Tippen */
      pruefe(z, 'Editor da', await p.locator('#editor .cm-editor').count() === 1);
      await p.evaluate(() => window.__editor.setzen('#include "megalib/display/display_draw.h"\nint main(void)\n{\n\t\n}\n'));
      pruefe(z, 'Farben', await p.evaluate(() => { const s = [...document.querySelectorAll('#editor .cm-line span')].find(e => e.textContent === 'int'); return !!s && getComputedStyle(s).color === 'rgb(78, 201, 176)'; }));
      await p.click('#editor .cm-line:nth-child(4)'); await p.keyboard.press('End');
      await p.keyboard.type('display_draw_re', { delay: 30 });
      await p.waitForSelector('.cm-tooltip-autocomplete', { timeout: 3000 }).catch(() => {});
      const liste = await p.$$eval('.cm-tooltip-autocomplete li', l => l.map(e => e.textContent));
      pruefe(z, 'Vorschlag display_draw_rect', liste.some(x => x.startsWith('display_draw_rect')), liste.slice(0, 3).join(' | '));
      await p.waitForTimeout(300); await p.keyboard.press('Enter'); await p.keyboard.type('(1, 2, ', { delay: 30 });
      await p.waitForSelector('.cm-signatur', { timeout: 3000 }).catch(() => {});
      const sig = await p.$eval('.cm-signatur', e => e.querySelector('b').textContent + ' / ' + e.querySelector('.text').textContent).catch(() => '');
      pruefe(z, 'Parameterhilfe', /width/.test(sig) && /Breite/.test(sig), sig);
      /* Die schliessende Klammer setzt der Editor selbst */
      await p.keyboard.type('3, 4, true', { delay: 20 }); await p.keyboard.press('End'); await p.keyboard.type(';');
      await p.waitForTimeout(1600);
      const zeilen = await p.$$eval('#editor .cm-line', l => l.map(e => e.textContent));
      pruefe(z, 'Code wie getippt', zeilen[3] === '\tdisplay_draw_rect(1, 2, 3, 4, true);', JSON.stringify(zeilen[3]));
      pruefe(z, 'ohne Fehler keine Markierung', await p.locator('.cm-lintRange-error').count() === 0);
      await p.keyboard.press('Backspace'); await p.waitForTimeout(1600);
      pruefe(z, 'Fehler beim Tippen markiert', await p.locator('.cm-lintRange-error').count() > 0);
      await p.keyboard.type(';'); await p.waitForTimeout(1600);
      pruefe(z, 'Markierung verschwindet', await p.locator('.cm-lintRange-error').count() === 0);
      const ort = await p.evaluate(() => { const v = window.__editor.ansicht, z = v.state.doc.line(4); return v.coordsAtPos(z.from + 5); });
      await p.mouse.move(ort.left + 2, (ort.top + ort.bottom) / 2);
      await p.waitForSelector('.cm-hilfe', { timeout: 3000 }).catch(() => {});
      const hilfe = await p.$eval('.cm-hilfe', e => e.textContent).catch(() => '');
      pruefe(z, 'Beschreibung beim Zeigen', /Zeichnet ein Rechteck/.test(hilfe) && /#include "megalib/.test(hilfe), hilfe);
      if (BILDER) { await p.keyboard.type('\n\tdisplay_draw_'); await p.waitForTimeout(500); await p.locator('section.karte').screenshot({ path: path.join(BILDER, kanal + '_editor.png') }); }
      /* Demo mit mehreren Dateien: Reiter, Start ueber die Adresse, Fehler in einer anderen Datei */
      await p.evaluate(() => { window.__ergebnis = null; location.hash = 'beispiel=traffic_racer'; });
      await p.waitForFunction(() => window.__ergebnis, null, { timeout: 30000 });
      const reiter = await p.$$eval('#reiter button', l => l.map(b => b.textContent));
      pruefe(z, 'Traffic Racer: 6 Reiter', reiter.length === 6 && reiter[0] === 'main.c', reiter.join(' '));
      await warte(1500);
      pruefe(z, 'Traffic Racer läuft', await p.evaluate(() => window.__ergebnis.ok) && await pixel(p) > 100, await pixel(p) + ' Pixel');
      if (BILDER) await p.locator('main').screenshot({ path: path.join(BILDER, kanal + '_traffic_racer.png') });
      await p.click('#reiter button[title="demos/traffic_racer/traffic_racer.c"]');
      pruefe(z, 'Reiter wechselt die Datei', /traffic_racer_run/.test(await p.evaluate(() => window.__editor.text())));
      await p.click('#reiter button[title="main.c"]');
      pruefe(z, 'zurück: main.c unverändert', /traffic_racer_run\(\);/.test(await p.evaluate(() => window.__editor.text())));
      const v = await p.evaluate(() => MEGASIM.vorschlag('x', 1, 1, {}).then(() => window.__editor.ansicht ? 'ok' : ''));
      await p.click('#reiter button[title="demos/traffic_racer/traffic_racer.c"]');
      await p.evaluate(() => { const v = window.__editor.ansicht; v.dispatch({ changes: { from: v.state.doc.length, insert: '\nint kaputt = ;\n' } }); });
      await p.click('#reiter button[title="main.c"]');
      await p.evaluate(() => { window.__ergebnis = null; }); await p.click('#start');
      await p.waitForFunction(() => window.__ergebnis, null, { timeout: 30000 });
      const zustand = await p.evaluate(() => ({ aktiv: document.querySelector('#reiter [aria-selected=true]').title, rot: [...document.querySelectorAll('#reiter .fehlerhaft')].map(b => b.title), strich: document.querySelectorAll('.cm-lintRange-error').length }));
      pruefe(z, 'Fehler in anderer Datei: Reiter rot, dorthin gewechselt, unterstrichen', v === 'ok' && zustand.aktiv === 'demos/traffic_racer/traffic_racer.c' && zustand.rot.length === 1 && zustand.strich > 0, JSON.stringify(zustand));
      pruefe(z, 'keine Seitenfehler', !seitenfehler.length, seitenfehler.join(' / '));
      console.log(`${kanal} ${br.version()}: ${z.join(' | ')}`);
    } catch (e) { fehler++; console.log(`${kanal}: ABBRUCH ${e.message.split('\n')[0]}`); }
    await br.close();
  }
  process.exit(fehler ? 1 : 0);
})();
