/*
 * vorspann_basis.h — steht vor jeder Datei, die der Browser-Simulator uebersetzt.
 *
 * Wie bei megasim (-include stdint.h -include stdbool.h) sind uint8_t und bool
 * ueberall bekannt.
 *
 * xcc kennt _Static_assert (C11) nicht. Bis xcc es kann, wird die Pruefung hier
 * uebergangen. Sie greift weiter beim Bauen mit avr-gcc und in megasim.
 */
#include <stdint.h>
#include <stdbool.h>
#define _Static_assert(bedingung, meldung) extern int _sim_static_assert_ersatz
