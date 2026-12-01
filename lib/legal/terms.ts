/**
 * Aktuelle Fassung der AGB (Fahrplan Marktstart, Schritt 11).
 *
 * Wer den Arbeitsbereich /app betritt, muss genau diese Fassung angenommen
 * haben; die Annahme liegt mit Zeitpunkt in public.terms_acceptances
 * (Migration 031). Ändert sich der AGB-Text, hier BEIDE Werte nachführen: Dann
 * bittet die App alle beim nächsten Besuch erneut um Zustimmung, und jede
 * gespeicherte Annahme bleibt einer bestimmten Fassung zugeordnet.
 *
 * Der Auftragsbearbeitungsvertrag (app/legal/avv) ist Bestandteil der AGB
 * (Ziffer 11). Ändert sich der AVV, gilt dasselbe: TERMS_VERSION, TERMS_LABEL
 * und AVV_LABEL nachführen und TERMS_HISTORY ergänzen.
 */
export const TERMS_VERSION = "2026-12-01";

/** Dieselbe Fassung für Menschen, angezeigt als «Stand» auf /legal/terms. */
export const TERMS_LABEL = "1. Dezember 2026";

/** Stand des Auftragsbearbeitungsvertrags auf /legal/avv. */
export const AVV_LABEL = "1. Dezember 2026";

/**
 * Was sich in jeder Fassung geändert hat, neueste zuerst. /app/zustimmung
 * zeigt allen, die schon einer älteren Fassung zugestimmt haben, die
 * Änderungen seit ihrer letzten Zustimmung: Eine Zustimmung trägt nur, wenn
 * klar ist, wozu sie gegeben wird. Bei einer neuen Fassung oben einen Eintrag
 * anfügen. Einträge, die niemand mehr braucht (alle haben später zugestimmt),
 * dürfen weg; wer noch älter zugestimmt hat, sieht dann alle verbliebenen.
 *
 * Die Versionen sind ISO-Daten (JJJJ-MM-TT) und lassen sich darum als Text
 * vergleichen.
 */
export const TERMS_HISTORY: { version: string; changes: string[] }[] = [
  {
    version: "2026-12-01",
    changes: [
      "Neu gehört der Auftragsbearbeitungsvertrag (AVV) zu den AGB. Er regelt, wie wir die Zeugnisdaten Ihrer Firma in deren Auftrag bearbeiten (Ziffer 11).",
      "Wer die AGB für eine Firma oder Organisation annimmt, bestätigt damit, dazu berechtigt zu sein (Ziffer 11).",
    ],
  },
  {
    version: "2026-11-30",
    changes: [
      "Die Erstellung von Zeugnissen ist während der Pilotphase bis 31. März 2027 kostenlos, nicht mehr unbegrenzt (Ziffer 2 und 4).",
      "Preise für die Zeit danach kündigen wir mindestens 30 Tage vorher an. Sie gelten erst, wenn Sie ihnen in der App zustimmen; für bereits erstellte Zeugnisse zahlen Sie nachträglich nichts (Ziffer 4).",
      "Neue AGB-Fassungen gelten erst mit Ihrer Zustimmung in der App (Ziffer 10).",
      "Die Anmeldung läuft per Code oder Anmeldelink (Ziffer 3).",
    ],
  },
];

/**
 * Alle Änderungen nach der zuletzt angenommenen Fassung. Ohne frühere
 * Zustimmung (Erstanmeldung) gibt es nichts zu vergleichen: leere Liste.
 */
export function termsChangesSince(acceptedVersions: string[]): string[] {
  if (acceptedVersions.length === 0) return [];
  const latest = acceptedVersions.reduce((a, b) => (b > a ? b : a));
  return TERMS_HISTORY.filter((entry) => entry.version > latest).flatMap((entry) => entry.changes);
}
