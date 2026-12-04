/*
 * sim_web.c — Browser-Teil des Simulators (WebAssembly, uebersetzt mit xcc).
 *
 * Alles andere teilt sich der Browser-Simulator mit megasim: Register, ADC,
 * EEPROM und ISR-Tabelle in fake_src/sim_api.c, das Display in twi_fake.c.
 *
 * Zeit: Es gibt keine Faeden. Die Zeit ist virtuell und wird in CPU-Takten
 * (12 MHz) gezaehlt. Sie laeuft weiter, wenn das Programm wartet (_delay_ms)
 * und mit jedem Schleifendurchlauf (__sim_takt, siehe vorspann.h). Dabei
 * loest megasim_web.js die faelligen Timer-Interrupts in zeitlicher
 * Reihenfolge aus. Derselbe Ablauf ergibt deshalb immer dasselbe Ergebnis.
 */
#include <stdint.h>
#include <stdbool.h>
#include "sim_api.h"

#define TAKTE_JE_US   12u            /* F_CPU = 12 MHz */
#define TAKTE_JE_SCHLEIFE 12u        /* ein Schleifendurchlauf zaehlt als 1 us */
#define SCHLEIFEN_JE_MELDUNG 50u     /* so oft wird megasim_web.js gefragt */

/* Vom Browser: Uhr um so viele Takte vorstellen, faellige Interrupts
   ausloesen und bei Bedarf das Programm kurz anhalten (JSPI). */
__attribute__((import_module("env"), import_name("web_warten")))
void web_warten(uint32_t takte);

void sim_delay_ms(uint32_t ms) { web_warten(ms * 1000u * TAKTE_JE_US); }
void sim_delay_us(uint32_t us) { web_warten(us * TAKTE_JE_US); }

static uint32_t _schleifen;
void __sim_takt(void)
{
    if (++_schleifen >= SCHLEIFEN_JE_MELDUNG)
    {
        _schleifen = 0;
        web_warten(SCHLEIFEN_JE_MELDUNG * TAKTE_JE_SCHLEIFE);
    }
}

/* ---- Interruptquellen, wie in sim.py ----
   Timer1: TIMER1_COMPA_vect im Takt von OCR1A, ohne eingestellten Timer mit
   15 Bildern je Sekunde (Vorgabe von megasim). COMPB bei OCIE1B einmal je
   Periode dazu. Timer0 und Timer2: Compare (CTC: OCR + 1 Schritte, sonst 256)
   und Ueberlauf (nicht in CTC), jeweils nur mit Freigabebit in TIMSK. */
enum { Q_T1, Q_T0_COMP, Q_T0_OVF, Q_T2_COMP, Q_T2_OVF, Q_ANZAHL };

static const uint16_t _teiler_t01[8] = { 0, 1, 8, 64, 256, 1024, 0, 0 };
static const uint16_t _teiler_t2[8]  = { 0, 1, 8, 32, 64, 128, 256, 1024 };

uint32_t web_quellen(void) { return Q_ANZAHL; }

/* Periode der Quelle in CPU-Takten, 0 = aus */
uint32_t web_periode(uint32_t q)
{
    uint32_t t;
    switch (q)
    {
    case Q_T1:
        t = _teiler_t01[TCCR1B_reg & 7];
        if (t && OCR1A_reg) return ((uint32_t)OCR1A_reg + 1u) * t;
        return 12000000u / 15u;
    case Q_T0_COMP:
        t = _teiler_t01[TCCR0_reg & 7];
        if (!t || !(TIMSK_reg & (1 << 1))) return 0;
        return ((TCCR0_reg & (1 << 3)) ? (uint32_t)OCR0_reg + 1u : 256u) * t;
    case Q_T0_OVF:
        t = _teiler_t01[TCCR0_reg & 7];
        if (!t || !(TIMSK_reg & (1 << 0)) || (TCCR0_reg & (1 << 3))) return 0;
        return 256u * t;
    case Q_T2_COMP:
        t = _teiler_t2[TCCR2_reg & 7];
        if (!t || !(TIMSK_reg & (1 << 7))) return 0;
        return ((TCCR2_reg & (1 << 3)) ? (uint32_t)OCR2_reg + 1u : 256u) * t;
    case Q_T2_OVF:
        t = _teiler_t2[TCCR2_reg & 7];
        if (!t || !(TIMSK_reg & (1 << 6)) || (TCCR2_reg & (1 << 3))) return 0;
        return 256u * t;
    }
    return 0;
}

void web_isr(uint32_t q)
{
    switch (q)
    {
    case Q_T1:
        sim_call_isr("TIMER1_COMPA_vect");
        if (TIMSK_reg & (1 << 3)) sim_call_isr("TIMER1_COMPB_vect");
        break;
    case Q_T0_COMP: sim_call_isr("TIMER0_COMP_vect"); break;
    case Q_T0_OVF:  sim_call_isr("TIMER0_OVF_vect");  break;
    case Q_T2_COMP: sim_call_isr("TIMER2_COMP_vect"); break;
    case Q_T2_OVF:  sim_call_isr("TIMER2_OVF_vect");  break;
    }
}

/* ---- Start und Zugriff fuer megasim_web.js ----
   Zuerst web_init (Konstruktoren: ISR anmelden, EEPROM mit 0xFF fuellen),
   dann darf megasim_web.js das gesicherte EEPROM zurueckschreiben, wie sim.py
   nach dem Laden der DLL. Danach web_start. */
void __wasm_call_ctors(void);
int __main_void(void);                /* so heisst int main(void) bei xcc */
void web_init(void)  { __wasm_call_ctors(); }
void web_start(void) { __main_void(); }

uint8_t *web_bildspeicher(void)   { return (uint8_t *)sim_framebuffer; }
volatile uint8_t  *web_pina(void)  { return &PINA_reg; }
volatile uint8_t  *web_porta(void) { return &PORTA_reg; }
volatile uint8_t  *web_ddra(void)  { return &DDRA_reg; }
volatile uint8_t  *web_portc(void) { return &PORTC_reg; }
volatile uint8_t  *web_ddrc(void)  { return &DDRC_reg; }
volatile uint16_t *web_poti(void)  { return &sim_poti; }
volatile uint8_t  *web_eeprom(void) { return sim_eeprom; }
void web_adc(void) { sim_adc_poll(); }
