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
  await p.evaluate(c => { window.__ergebnis = null; document.getElementById('code').value = c; }, code);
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
      pruefe(z, '21 Beispiele', await p.locator('#beispiel option').count() === 21);
      await p.selectOption('#beispiel', 'display_draw_sprite_collides');
      const u = await starte(p, await p.inputValue('#code'));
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
      pruefe(z, 'keine Seitenfehler', !seitenfehler.length, seitenfehler.join(' / '));
      console.log(`${kanal} ${br.version()}: ${z.join(' | ')}`);
    } catch (e) { fehler++; console.log(`${kanal}: ABBRUCH ${e.message.split('\n')[0]}`); }
    await br.close();
  }
  process.exit(fehler ? 1 : 0);
})();
