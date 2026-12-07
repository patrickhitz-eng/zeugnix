import { companyInfo } from "@/lib/legal/company-info";
import { ANMELDUNG, AUSLANDZUGRIFF_NINE, MAIL } from "@/lib/legal/hosting-phase";

/**
 * Empfänger von Personendaten: EINE Quelle für die Datenschutzerklärung
 * (app/legal/privacy, Abschnitt 5) und Anhang 3 des
 * Auftragsbearbeitungsvertrags (app/legal/avv). Beide Seiten lesen von hier
 * und können darum nicht auseinanderlaufen. Die Liste setzt sich aus den drei
 * Schaltern in lib/legal/hosting-phase.ts zusammen (dort die Bedingungen fürs
 * Umlegen).
 *
 * Neuer Unterauftragsbearbeiter für Zeugnisdaten: Der AVV verlangt, ihn
 * mindestens 30 Tage vorher per E-Mail anzukündigen (AVV § 6.2). Erst
 * ankündigen, dann hier eintragen und deployen.
 *
 * basis = null heisst: Der Anbieter bearbeitet die Daten nur in der Schweiz,
 * es gibt keine Bekanntgabe ins Ausland.
 *
 * Standort Altstetten (Server): von Silvan am 20.11.2026 bestätigt.
 * Sicherungen (B3, seit 25.11.2026, deploy/nine/b3-zweitkopie.md): stündlich
 * verschlüsselt auf dem Server (14 Tage) und als Zweitkopie im nine Object
 * Storage, Rechenzentrum es34 in Rümlang (Bucket advisori-zeugnio-bucket);
 * dazu nines tägliche Serversicherung (7 Tage; nines nächtliche DB-Dumps liegen
 * 10 Tage auf dem Server, ein gelöschter Eintrag ist damit nach spätestens 17
 * Tagen aus nines Sicherungen, SVC-119656, 30.11.2026). Die Zweitkopie bleibt
 * höchstens 56 Tage plus 14 Tage als alte Version, also rund zehn Wochen
 * (Datenschutzerklärung Abschnitt 6, AVV § 10.2 und Anhang 2). Ändert sich die
 * Aufbewahrung, dort und in der FAQ nachziehen.
 * Supabase: Die Kopie der Daten ist seit 21.11.2026 gelöscht (5.10), die
 * Anmeldung läuft seit Cutover B (23.11.2026) auf advisori01. Mit
 * ANMELDUNG = "nine" fällt der Supabase-Eintrag weg; das Supabase-Projekt ist
 * seit 25.11.2026 gelöscht (deploy/nine/b2-supabase-loeschen.md).
 * Der Eintrag SUPABASE bleibt nur als Rückweg des Schalters im Code.
 *
 * Cloudflare: nines AVV (Anhang 3, Abschnitt B) sieht Cloudflare nur bei
 * Buchung vor; der Hub verlangt die Nennung (standards/datenschutz.md).
 * Solange der Auslandzugriff «moeglich» ist, steht es mit Vorbehalt drin,
 * danach ausdrücklich verneint.
 */
export type Recipient = { name: string; task: string; location: string; basis: string | null };

const NINE_ABROAD = AUSLANDZUGRIFF_NINE === "moeglich";
const OWN_LOGIN = ANMELDUNG === "nine";

const NINE: Recipient = {
  name: "Nine Internet Solutions AG, Zürich",
  task: `Hosting der Anwendung, ${OWN_LOGIN ? "der Anmeldung, " : ""}der Datenbank und der Firmenlogos auf einem verwalteten Server`,
  location:
    "Server im Rechenzentrum Zürich-Altstetten. Die Datenbank wird stündlich verschlüsselt gesichert, eine Kopie dieser Sicherungen liegt in einem zweiten Rechenzentrum von nine in Rümlang, zusätzlich sichert nine den Server täglich; alle Rechenzentren von nine liegen im Kanton Zürich (Schweiz). " +
    (NINE_ABROAD
      ? "Für Notfälle und Wartung ausserhalb der Bürozeiten kann die Tochtergesellschaft Nine Internet Solutions Ltd. aus Kanada auf den Server zugreifen; sie speichert dort keine Daten. Für Netz- und DDoS-Schutz führt nine zudem Cloudflare, Inc. (USA) als Unterauftragsbearbeiter, soweit dieser Dienst eingesetzt wird"
      : "Den Zugriff von Gesellschaften der nine-Gruppe ausserhalb der Schweiz haben wir ausgeschlossen. Dienste, für die nine Unterauftragsbearbeiter ausserhalb der Schweiz beizieht (etwa Cloudflare), nutzen wir nicht"),
  basis: NINE_ABROAD
    ? "für den Zugriff aus Kanada die Feststellung des Bundesrats, dass Kanada einen angemessenen Datenschutz gewährleistet (Anhang 1 der Datenschutzverordnung); für Cloudflare die Garantien im Auftragsbearbeitungsvertrag von nine (Standardvertragsklauseln, soweit anwendbar)"
    : null,
};

const SUPABASE: Recipient = {
  name: "Supabase Pte. Ltd, Singapur (Supabase-Gruppe, USA)",
  task: "Anmeldung: Benutzerkonten mit E-Mail-Adresse, Anmeldesitzungen und Einmal-Codes",
  location:
    "Anmeldung in Frankfurt (Deutschland). Betriebsprotokolle und Support können ausserhalb der EU bearbeitet werden, namentlich in den USA und in Singapur. Die übrigen Daten aus der Zeit vor dem Umzug haben wir bei Supabase gelöscht; sie bleiben nur noch bis spätestens 29. November 2026 in Supabases eigenen Sicherungen",
  basis: "Standardvertragsklauseln der EU-Kommission mit Schweizer Ergänzung",
};

const RESEND: Recipient = {
  name: "Resend (Plus Five Five, Inc.), USA",
  task: "Versand von E-Mails (Anmeldelinks und -codes, Einladungen, Freigaben) und Empfang von E-Mails an Adressen @zeugnio.ch",
  location:
    "Versand und Empfang über Amazon Web Services in Irland. Kontodaten, Versandprotokolle und Metadaten speichert Resend in den USA, Protokolle während 30 Tagen",
  basis: "Standardvertragsklauseln der EU-Kommission mit Bestimmungen für Bekanntgaben aus der Schweiz",
};

export const MAILOMAT: Recipient = {
  name: "mailXpert GmbH, Zürich (mailomat.swiss)",
  task: "Versand von E-Mails (Anmeldecodes, Einladungen, Freigaben)",
  location: "Versand und Protokolle in der Schweiz",
  basis: null,
};

/**
 * Auftragsbearbeiter des Dienstes = Unterauftragsbearbeiter für Zeugnisdaten
 * (AVV Anhang 3).
 */
export const RECIPIENTS: Recipient[] = [
  NINE,
  ...(OWN_LOGIN ? [] : [SUPABASE]),
  MAIL === "resend" ? RESEND : MAILOMAT,
];

/** Staaten ausserhalb der Schweiz, in die der Dienst Personendaten bekanntgibt (Art. 19 Abs. 4 DSG). */
export const ABROAD_STATES: string[] = [
  ...(OWN_LOGIN ? [] : ["Deutschland"]),
  ...(MAIL === "resend" ? ["Irland"] : []),
  ...(NINE_ABROAD ? ["Kanada"] : []),
  ...(!OWN_LOGIN || MAIL === "resend" || NINE_ABROAD ? ["die USA"] : []),
  ...(OWN_LOGIN ? [] : ["Singapur"]),
];

export function joinDe(items: string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} und ${items[items.length - 1]}`;
}

/**
 * Nicht Teil des Dienstes, aber Empfänger: unsere eigene Korrespondenz. Kein
 * Unterauftragsbearbeiter für Zeugnisdaten, gehört darum NICHT in Anhang 3
 * des Auftragsbearbeitungsvertrags. Gilt in jedem Zustand.
 */
export const CORRESPONDENCE: Recipient = {
  name: "Microsoft Ireland Operations Ltd, Irland (Microsoft-Gruppe, USA)",
  task: `Microsoft 365 für E-Mails an ${companyInfo.contactEmail} und unsere übrige Korrespondenz`,
  location:
    "Microsoft kann diese Daten auch ausserhalb der Schweiz bearbeiten, namentlich in der EU und in den USA",
  basis:
    "Standardvertragsklauseln der EU-Kommission und die Zertifizierung von Microsoft im Data Privacy Framework (EU-US und Swiss-US)",
};
