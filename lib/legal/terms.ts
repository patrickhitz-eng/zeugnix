/**
 * Aktuelle Fassung der AGB (Fahrplan Marktstart, Schritt 11).
 *
 * Wer den Arbeitsbereich /app betritt, muss genau diese Fassung angenommen
 * haben; die Annahme liegt mit Zeitpunkt in public.terms_acceptances
 * (Migration 031). Ändert sich der AGB-Text, hier BEIDE Werte nachführen: Dann
 * bittet die App alle beim nächsten Besuch erneut um Zustimmung, und jede
 * gespeicherte Annahme bleibt einer bestimmten Fassung zugeordnet.
 */
export const TERMS_VERSION = "2026-11-30";

/** Dieselbe Fassung für Menschen, angezeigt als «Stand» auf /legal/terms. */
export const TERMS_LABEL = "30. November 2026";

/**
 * Was sich gegenüber der vorherigen Fassung geändert hat. /app/zustimmung
 * zeigt die Liste allen, die schon einer älteren Fassung zugestimmt haben:
 * Eine Zustimmung trägt nur, wenn klar ist, wozu sie gegeben wird. Bei jeder
 * neuen Fassung ersetzen (nicht anhängen).
 */
export const TERMS_CHANGES: string[] = [
  "Die Erstellung von Zeugnissen ist während der Pilotphase bis 31. März 2027 kostenlos, nicht mehr unbegrenzt (Ziffer 2 und 4).",
  "Preise für die Zeit danach kündigen wir mindestens 30 Tage vorher an. Sie gelten erst, wenn Sie ihnen in der App zustimmen; für bereits erstellte Zeugnisse zahlen Sie nachträglich nichts (Ziffer 4).",
  "Neue AGB-Fassungen gelten erst mit Ihrer Zustimmung in der App (Ziffer 10).",
  "Die Anmeldung läuft per Code oder Anmeldelink (Ziffer 3).",
];
