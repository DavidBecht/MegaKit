/*
 * vorspann.h — steht vor jeder Datei des Projekts (main.c, megalib).
 *
 * Jede Schleife ruft __sim_takt() auf (sim_web.c). Damit laeuft die
 * virtuelle Zeit auch in Schleifen ohne _delay_ms weiter, und faellige
 * Interrupts kommen an:
 *     while (!frame_ready);         // endet, sobald Timer1 das Flag setzt
 *     while (1) { x++; }            // haengt den Browser nicht auf
 * Auf dem AVR ist das der Faden, der nebenher die ISR ausfuehrt. Die
 * Nachbildung selbst (fake_src, sim_web.c) bekommt nur vorspann_basis.h.
 */
#include "vorspann_basis.h"
void __sim_takt(void);
#define while(...) while (__sim_takt(), (__VA_ARGS__))
#define for(...) for (__VA_ARGS__) if (__sim_takt(), 0) ; else
