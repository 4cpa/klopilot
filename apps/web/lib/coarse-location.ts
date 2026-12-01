/**
 * Grobe Ortung erkennen.
 *
 * Desktop-Browser ohne GPS schätzen die Position aus WLAN- oder IP-Daten. Das
 * Ergebnis kann dann Kilometer daneben liegen (z. B. Nachbarstadt), der Browser
 * meldet das aber über `coords.accuracy` (Radius in Metern). Ab diesem Radius
 * zeigt die Karte einen Hinweis. Bei genauer Ortung (WLAN, GPS) erscheint nichts.
 */
export const COARSE_LOCATION_THRESHOLD_M = 5000;

/**
 * Liefert den gerundeten Genauigkeitsradius in km, wenn die Ortung als zu grob
 * gilt, sonst `null` (kein Hinweis). Ungültige Werte (NaN, <= 0, fehlend) ergeben
 * ebenfalls `null`: ohne verlässliche Angabe wird nichts behauptet.
 */
export function coarseLocationKm(accuracyM: number | null | undefined): number | null {
  if (accuracyM == null || !Number.isFinite(accuracyM) || accuracyM <= 0) return null;
  if (accuracyM < COARSE_LOCATION_THRESHOLD_M) return null;
  return Math.max(1, Math.round(accuracyM / 1000));
}
