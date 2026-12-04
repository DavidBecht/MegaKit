"""Vorschlagsliste fuer die Code-Vervollstaendigung von megasim-web.

Erzeugt aus denselben Quellen wie Simulator und Doku-Seite, damit die Liste
immer zur megalib passt:
  - megalib: alle dokumentierten Funktionen, Makros, Konstanten und Typen der
    Header in docs/inhalt.py (gelesen mit docs/kopf_lesen.py wie die Doku),
    dazu Enum-Werte und Strukturfelder
  - Register und Bits aus megasim/fake_avr/avr/io.h
  - avr-libc, soweit megasim sie nachbildet (delay, eeprom, pgmspace, ISR)
  - C-Schluesselwoerter und Typen

Ein Eintrag: { n: Name, a: Art, s: Signatur, b: Kurzbeschreibung,
               p: [[Parameter, Beschreibung], ...], h: Header }
Nur n und a sind immer da. Art: funktion, makro, konstante, typ, wert (Enum),
feld (Strukturfeld), register, bit, vektor, wort (Schluesselwort), header.
"""
import os
import re
import sys

HIER = os.path.dirname(os.path.abspath(__file__))
WURZEL = os.path.dirname(os.path.dirname(HIER))
DOCS = os.path.join(WURZEL, "docs")
FAKE_AVR = os.path.join(WURZEL, "megasim", "fake_avr")

REGISTER = {
    "PINA": "Eingang Port A: Taster S0-S3 an PA0-PA3 (gedrueckt = 0)",
    "DDRA": "Richtung Port A: 1 = Ausgang, 0 = Eingang",
    "PORTA": "Ausgang Port A, bei Eingaengen 1 = Pull-up ein (noetig fuer die Taster)",
    "PINB": "Eingang Port B", "DDRB": "Richtung Port B", "PORTB": "Ausgang Port B",
    "PINC": "Eingang Port C", "DDRC": "Richtung Port C: 0xFF fuer die LEDs",
    "PORTC": "Ausgang Port C: LEDs L0-L7",
    "PIND": "Eingang Port D", "DDRD": "Richtung Port D", "PORTD": "Ausgang Port D",
    "TCCR0": "Timer0: Betriebsart und Vorteiler", "OCR0": "Timer0: Vergleichswert",
    "TCNT0": "Timer0: Zaehlerstand",
    "TCCR1A": "Timer1: Steuerregister A", "TCCR1B": "Timer1: Steuerregister B, Vorteiler",
    "OCR1A": "Timer1: Vergleichswert A (16 Bit)", "OCR1B": "Timer1: Vergleichswert B (16 Bit)",
    "TCNT1": "Timer1: Zaehlerstand (16 Bit)",
    "TCCR2": "Timer2: Betriebsart und Vorteiler", "OCR2": "Timer2: Vergleichswert",
    "TCNT2": "Timer2: Zaehlerstand",
    "TIMSK": "Timer-Interrupts einschalten", "TIFR": "Timer-Interrupt-Flags",
    "ADMUX": "ADC: Kanal (Poti = 5) und Referenz", "ADCSRA": "ADC: Steuerung und Status",
    "ADCW": "ADC: Ergebnis 0-1023", "ADC": "ADC: Ergebnis 0-1023",
    "ADCH": "ADC: oberes Byte des Ergebnisses", "ADCL": "ADC: unteres Byte des Ergebnisses",
}

BITS = {
    "ADEN": "ADCSRA: ADC einschalten", "ADSC": "ADCSRA: Wandlung starten, 0 = fertig",
    "ADIE": "ADCSRA: ADC-Interrupt einschalten", "ADIF": "ADCSRA: Wandlung fertig (Flag)",
    "ADATE": "ADCSRA: automatisch neu starten", "ADLAR": "ADMUX: Ergebnis linksbuendig",
    "TOIE0": "TIMSK: Ueberlauf-Interrupt Timer0", "OCIE0": "TIMSK: Vergleichs-Interrupt Timer0",
    "TOIE1": "TIMSK: Ueberlauf-Interrupt Timer1", "OCIE1A": "TIMSK: Vergleichs-Interrupt A Timer1",
    "OCIE1B": "TIMSK: Vergleichs-Interrupt B Timer1",
    "TOIE2": "TIMSK: Ueberlauf-Interrupt Timer2", "OCIE2": "TIMSK: Vergleichs-Interrupt Timer2",
    "WGM01": "TCCR0: CTC-Betrieb (bis OCR0 zaehlen)", "WGM21": "TCCR2: CTC-Betrieb (bis OCR2 zaehlen)",
    "WGM12": "TCCR1B: CTC-Betrieb (bis OCR1A zaehlen)",
}

# Was megasim von avr-libc nachbildet (fake_avr), mit Signatur fuer die Parameterhilfe
AVR = [
    ("_delay_ms", "makro", "void _delay_ms(double ms)", "Wartet ms Millisekunden.", "util/delay.h"),
    ("_delay_us", "makro", "void _delay_us(double us)", "Wartet us Mikrosekunden.", "util/delay.h"),
    ("sei", "makro", "void sei(void)", "Interrupts global einschalten.", "avr/interrupt.h"),
    ("cli", "makro", "void cli(void)", "Interrupts global ausschalten.", "avr/interrupt.h"),
    ("ISR", "makro", "ISR(vektor)", "Interrupt-Routine, z. B. ISR(TIMER0_OVF_vect) { ... }", "avr/interrupt.h"),
    ("PSTR", "makro", "PSTR(text)", "Text im Flash statt im SRAM, fuer die _P-Funktionen.", "avr/pgmspace.h"),
    ("PROGMEM", "makro", None, "Legt eine Tabelle im Flash ab.", "avr/pgmspace.h"),
    ("EEMEM", "makro", None, "Legt eine Variable im EEPROM ab.", "avr/eeprom.h"),
    ("pgm_read_byte", "makro", "uint8_t pgm_read_byte(const void *adresse)", "Liest ein Byte aus dem Flash.", "avr/pgmspace.h"),
    ("pgm_read_word", "makro", "uint16_t pgm_read_word(const void *adresse)", "Liest 16 Bit aus dem Flash.", "avr/pgmspace.h"),
    ("_BV", "makro", "_BV(bit)", "Bitmaske: _BV(3) = (1 << 3).", "avr/io.h"),
    ("F_CPU", "konstante", "#define F_CPU 12000000UL", "Taktfrequenz der MEGACARD: 12 MHz.", None),
    ("ATOMIC_BLOCK", "makro", "ATOMIC_BLOCK(art)", "Block ohne Unterbrechung durch Interrupts.", "util/atomic.h"),
    ("ATOMIC_RESTORESTATE", "konstante", None, None, "util/atomic.h"),
    ("ATOMIC_FORCEON", "konstante", None, None, "util/atomic.h"),
]

VEKTOREN = {
    "TIMER0_COMP_vect": "Timer0 hat OCR0 erreicht", "TIMER0_OVF_vect": "Timer0 ist uebergelaufen",
    "TIMER1_COMPA_vect": "Timer1 hat OCR1A erreicht (belegt die megalib fuer Sprites)",
    "TIMER1_COMPB_vect": "Timer1 hat OCR1B erreicht",
    "TIMER2_COMP_vect": "Timer2 hat OCR2 erreicht (belegt die megalib fuer den Ton)",
    "TIMER2_OVF_vect": "Timer2 ist uebergelaufen", "ADC_vect": "ADC-Wandlung fertig",
}

WOERTER = ("if else while for do switch case default break continue return goto sizeof "
           "static const volatile extern register inline struct union enum typedef "
           "void char short int long signed unsigned float double "
           "true false NULL")
TYPEN = "uint8_t int8_t uint16_t int16_t uint32_t int32_t uint64_t int64_t bool size_t"
INCLUDES = ["avr/io.h", "avr/interrupt.h", "avr/eeprom.h", "avr/pgmspace.h", "util/delay.h",
            "util/atomic.h", "stdint.h", "stdbool.h", "stdlib.h", "string.h", "stdio.h"]


def _eeprom():
    """Prototypen aus fake_avr/avr/eeprom.h."""
    with open(os.path.join(FAKE_AVR, "avr", "eeprom.h"), encoding="utf-8") as f:
        for m in re.finditer(r"^\s*(\w+)\s+(eeprom_\w+)\s*\(([^)]*)\)\s*;", f.read(), re.M):
            sig = f"{m.group(1)} {m.group(2)}({' '.join(m.group(3).split())})"
            was = "Liest aus dem EEPROM." if "read" in m.group(2) else (
                "Schreibt ins EEPROM, nur wenn sich der Wert aendert." if "update" in m.group(2)
                else "Schreibt ins EEPROM.")
            yield m.group(2), sig, was


def _bits():
    with open(os.path.join(FAKE_AVR, "avr", "io.h"), encoding="utf-8") as f:
        for m in re.finditer(r"^#define\s+([A-Z][A-Z0-9_]*)\s+(\S+)", f.read(), re.M):
            name, wert = m.groups()
            if name in REGISTER or wert.endswith("_reg") or name.startswith("FAKE") or name == "F_CPU":
                continue
            yield name


def erzeugen():
    sys.path.insert(0, DOCS)
    import inhalt
    import kopf_lesen

    liste, gesehen = [], set()

    def neu(**e):
        if e["n"] in gesehen:
            return
        gesehen.add(e["n"])
        liste.append({k: v for k, v in e.items() if v})

    for header in inhalt.HEADER.values():
        pfad = os.path.join(WURZEL, "megalib", *header.split("/"))
        for e in kopf_lesen.header_lesen(pfad):
            sig = e["signatur"].rstrip(";")
            if e["art"] == "typ":
                sig = None
            neu(n=e["name"], a=e["art"], s=sig, b=e["brief"], h=header,
                p=[list(p) for p in e["params"]])
            for feld in e["felder"]:
                if feld.get("intern"):
                    continue
                wert = "{" not in e["quelle"] or "enum" in e["quelle"].split("{")[0]
                neu(n=feld["name"], a="wert" if wert else "feld",
                    s=" ".join(feld["deklaration"].split()), b=feld["text"], h=header)

    for name, sig, was in _eeprom():
        neu(n=name, a="funktion", s=sig, b=was, h="avr/eeprom.h")
    for name, art, sig, was, header in AVR:
        neu(n=name, a=art, s=sig, b=was, h=header)
    with open(os.path.join(FAKE_AVR, "avr", "io.h"), encoding="utf-8") as f:
        vorhanden = set(re.findall(r"^#define\s+(\w+)", f.read(), re.M))
    for name, was in REGISTER.items():
        if name in vorhanden:       # nur, was megasim nachbildet
            neu(n=name, a="register", b=was, h="avr/io.h")
    for name in _bits():
        port = re.fullmatch(r"P([A-D])([0-7])", name)
        was = BITS.get(name) or (f"Bit {port.group(2)} von Port {port.group(1)}" if port else None)
        neu(n=name, a="bit", b=was, h="avr/io.h")
    for name, was in VEKTOREN.items():
        neu(n=name, a="vektor", b=was, h="avr/interrupt.h")
    for w in WOERTER.split():
        neu(n=w, a="wort")
    for w in TYPEN.split():
        neu(n=w, a="typ", h="stdbool.h" if w == "bool" else "stdint.h")

    for h in list(inhalt.HEADER.values()) + INCLUDES:
        liste.append({"n": h, "a": "header"})
    return liste


if __name__ == "__main__":
    import json
    l = erzeugen()
    arten = {}
    for e in l:
        arten[e["a"]] = arten.get(e["a"], 0) + 1
    print(len(l), arten)
    print(json.dumps([e for e in l if e["n"] in ("display_draw_rect", "FONT_SIZE_2X", "eeprom_read_byte", "ADSC")],
                     ensure_ascii=False, indent=1))
