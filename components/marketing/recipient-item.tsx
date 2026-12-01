import type { Recipient } from "@/lib/legal/recipients";

/**
 * Ein Empfänger als Listenpunkt: Name, Aufgabe, Ort und die Grundlage für das
 * Ausland. Gemeinsam für Datenschutzerklärung (Abschnitt 5) und AVV
 * (Anhang 3), damit beide denselben Wortlaut zeigen.
 */
export function RecipientItem({ r }: { r: Recipient }) {
  return (
    <li>
      <strong className="font-medium text-ink-800">{r.name}</strong> – {r.task}.{" "}
      {r.location}.{" "}
      {r.basis
        ? `Grundlage für die Bekanntgabe ausserhalb der Schweiz und des EWR: ${r.basis}.`
        : "Keine Bekanntgabe ins Ausland."}
    </li>
  );
}
