import Link from "next/link";
import type { ReactNode } from "react";
import { LegalContent } from "@/components/marketing/legal-content";
import { RecipientItem } from "@/components/marketing/recipient-item";
import { companyInfo } from "@/lib/legal/company-info";
import { MAIL } from "@/lib/legal/hosting-phase";
import { ABROAD_STATES, MAILOMAT, RECIPIENTS } from "@/lib/legal/recipients";
import { AVV_LABEL } from "@/lib/legal/terms";
import { RETENTION } from "@/lib/retention";
import { siteConfig } from "@/lib/site-config";

export const metadata = { title: "Auftragsbearbeitungsvertrag" };

// Auftragsbearbeitungsvertrag (AVV) nach Art. 9 DSG und Art. 28 DSGVO,
// Bestandteil der AGB (Ziffer 11) und mit ihnen per Klick angenommen
// (Outreach-Plan 3.11.2026: «AGB und AVV per Klick»). Grundlage ist der
// Entwurf vom 28.10.2026 (Claude-Doc «zeugnio – Auftragsbearbeitungsvertrag
// (Entwurf)», mit den Fakten-Updates vom 24.11.), angepasst an den Stand vom
// 1.12.2026: Sitzung 14 Tage (910), Sicherungen bis zehn Wochen (B3), Export
// ohne Word, keine Unterschrift, Treuhand-Fall (§ 2.3).
//
// TODO(Silvan): Anwaltliche Prüfung bis März 2027 (Entscheid 3.11.2026), mit
// AGB und Datenschutzerklärung zusammen.
//
// Jede Aussage muss dem Betrieb entsprechen. Wer Anbieter, Fristen oder
// Schutzmassnahmen ändert, ändert sie hier mit. Anhang 3 liest die
// Empfänger aus lib/legal/recipients.ts. Eine Änderung dieses Texts ist eine
// neue AGB-Fassung: TERMS_VERSION in lib/legal/terms.ts nachführen.

const strong = "font-medium text-ink-800";
const linkClass = "underline underline-offset-2 hover:text-petrol-700";

function Clauses({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-1.5 pl-5">{children}</ol>;
}

function Table({ head, rows }: { head: [string, string]; rows: [string, ReactNode][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-[13.5px] leading-relaxed">
        <thead>
          <tr className="border-b border-ink-200 text-ink-800">
            <th className="w-1/3 py-2 pr-4 font-medium">{head[0]}</th>
            <th className="py-2 font-medium">{head[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label} className="border-b border-ink-100 align-top">
              <td className="py-2 pr-4 text-ink-800">{label}</td>
              <td className="py-2">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Page() {
  const { name, domain } = siteConfig;
  const mail = (
    <a href={`mailto:${companyInfo.contactEmail}`} className="underline">
      {companyInfo.contactEmail}
    </a>
  );
  const privacy = (
    <Link href="/legal/privacy" className={linkClass}>
      Datenschutzerklärung
    </Link>
  );
  const terms = (
    <Link href="/legal/terms" className={linkClass}>
      AGB
    </Link>
  );
  const usa = ABROAD_STATES.includes("die USA");

  return (
    <LegalContent
      // Bedingte Trennstellen (U+00AD): Das eine lange Wort passt in 40px
      // nicht auf eine Handybreite und würde sonst abgeschnitten.
      title={"Auftrags­bearbeitungs­vertrag"}
      updated={AVV_LABEL}
      intro={
        <>
          Dieser Vertrag regelt, wie die {companyInfo.legalName} Personendaten
          im Auftrag ihrer Kundinnen und Kunden bearbeitet, wenn diese {domain}{" "}
          nutzen (Art. 9 DSG und, soweit anwendbar, Art. 28 DSGVO). Er ist
          Bestandteil der {terms} (Ziffer 11) und gilt mit deren Annahme. Eine
          unterzeichnete Fassung erhalten Sie auf Anfrage an {mail}.
        </>
      }
      sections={[
        {
          heading: "§ 1 Parteien",
          body: (
            <>
              <ul className="list-disc space-y-1.5 pl-5">
                <li>
                  <strong className={strong}>Verantwortlicher («Kunde»):</strong>{" "}
                  die Firma oder Organisation, in deren Namen die AGB auf{" "}
                  {domain} angenommen werden, etwa ein Arbeitgeber oder eine
                  Treuhandfirma.
                </li>
                <li>
                  <strong className={strong}>Auftragsbearbeiterin («advisori»):</strong>{" "}
                  {companyInfo.legalName}, {companyInfo.address.street},{" "}
                  {companyInfo.address.zipCity}, {companyInfo.address.country},
                  Betreiberin von {domain}.
                </li>
              </ul>
              <p>
                Wer die AGB für den Kunden annimmt, bestätigt damit, dazu
                berechtigt zu sein. Bei Widersprüchen zum Datenschutz geht
                dieser Vertrag den AGB vor.
              </p>
            </>
          ),
        },
        {
          heading: "§ 2 Gegenstand, Rollen und Dauer",
          body: (
            <Clauses>
              <li>
                advisori stellt dem Kunden {domain} bereit, um
                Arbeitszeugnisse zu erstellen, von Vorgesetzten beurteilen zu
                lassen, zu versiegeln und durch Dritte prüfbar zu machen. Art,
                Zweck, Datenarten und betroffene Personen stehen in Anhang 1.
              </li>
              <li>
                Für die Zeugnisdaten ist der Kunde Verantwortlicher und advisori
                Auftragsbearbeiterin. Für die Benutzerkonten, die Website und
                die Prüfung hochgeladener Zeugnisse auf {domain}/verify ist
                advisori selbst verantwortlich; dafür gilt die {privacy}.
              </li>
              <li>
                Bearbeitet der Kunde die Zeugnisdaten seinerseits im Auftrag
                Dritter, etwa als Treuhandfirma für ihre Mandanten, ist advisori
                dafür Unterauftragsbearbeiterin. Der Kunde stellt sicher, dass
                seine Auftraggeber dem Beizug von advisori zugestimmt haben
                (Art. 9 Abs. 3 DSG), und darf ihnen diesen Vertrag weitergeben.
              </li>
              <li>
                Es gilt das Schweizer Datenschutzgesetz (DSG). Untersteht der
                Kunde der Datenschutz-Grundverordnung der EU (DSGVO), etwa
                wegen eines Sitzes in Liechtenstein oder einem anderen Staat
                des EWR, gilt zusätzlich Art. 28 DSGVO. Die Begriffe richten
                sich nach dem jeweils anwendbaren Recht.
              </li>
              <li>
                Der Vertrag läuft, solange der Kunde {domain} nutzt, und endet
                mit der Nutzung. Die Pflichten zu Vertraulichkeit, Löschung und
                Register (§ 10) gelten darüber hinaus.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "§ 3 Weisungen und Zweckbindung",
          body: (
            <Clauses>
              <li>
                advisori bearbeitet die Zeugnisdaten nur auf dokumentierte
                Weisung des Kunden. Weisungen sind dieser Vertrag, die AGB und
                das, was der Kunde in {domain} eingibt und auslöst. Weitere
                Weisungen erteilt er schriftlich oder per E-Mail.
              </li>
              <li>
                advisori nutzt die Zeugnisdaten für keine eigenen Zwecke. Sie
                werden nicht verkauft, nicht für Werbung genutzt und nicht zum
                Training von KI-Modellen verwendet. Bei der Bearbeitung der
                Zeugnisdaten setzt {name} keine künstliche Intelligenz ein;
                Zeugnistexte entstehen aus Satzbausteinen.
              </li>
              <li>
                Hält advisori eine Weisung für rechtswidrig, teilt sie dies dem
                Kunden sofort mit und darf die Ausführung bis zur Klärung
                aussetzen.
              </li>
              <li>
                Muss advisori Daten aufgrund einer gesetzlichen Pflicht
                herausgeben, informiert sie den Kunden vorher, sofern das Gesetz
                dies nicht verbietet.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "§ 4 Vertraulichkeit",
          body: (
            <p>
              Zugriff auf die Zeugnisdaten erhalten nur Personen, die advisori
              für Betrieb und Support braucht. Sie sind zur Vertraulichkeit
              verpflichtet, auch über das Ende ihrer Tätigkeit hinaus. Inhalte
              eines Kunden sehen sie nur auf dessen Anfrage oder wenn es zur
              Behebung einer Störung nötig ist.
            </p>
          ),
        },
        {
          heading: "§ 5 Datensicherheit und Unterstützung",
          body: (
            <Clauses>
              <li>
                advisori trifft die technischen und organisatorischen
                Massnahmen nach Anhang 2 (Art. 8 DSG, Art. 32 DSGVO). Sie darf
                sie dem Stand der Technik anpassen, solange das Schutzniveau
                nicht sinkt.
              </li>
              <li>
                Viele Anfragen betroffener Personen kann der Kunde selbst
                erfüllen: Er kann ihre Daten in {domain} einsehen, berichtigen,
                exportieren und löschen. Wendet sich eine betroffene Person an
                advisori, leitet advisori die Anfrage an den Kunden weiter und
                unterstützt ihn innert 10 Arbeitstagen.
              </li>
              <li>
                advisori unterstützt den Kunden in zumutbarem Umfang bei
                Datenschutz-Folgenabschätzungen, bei Meldungen nach § 8 und bei
                Anfragen von Aufsichtsbehörden.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "§ 6 Unterauftragsbearbeiter",
          body: (
            <Clauses>
              <li>
                Der Kunde genehmigt die Unterauftragsbearbeiter in Anhang 3.
              </li>
              <li>
                Weitere oder neue Unterauftragsbearbeiter kündigt advisori
                mindestens 30 Tage vorher per E-Mail an die Admin-Personen des
                Kunden an. Der Kunde kann innert 14 Tagen aus wichtigem Grund
                widersprechen. Finden die Parteien keine Lösung, darf der Kunde
                den Vertrag auf den Zeitpunkt des Wechsels kündigen.
              </li>
              <li>
                advisori verpflichtet jeden Unterauftragsbearbeiter vertraglich
                auf ein gleichwertiges Schutzniveau und haftet für ihn wie für
                eigenes Handeln.
              </li>
              <li>
                Ausgenommen sind Hilfsleistungen ohne Zugriff auf
                Zeugnisdaten, etwa Telefonie, Buchhaltung oder die Überwachung
                der Sicherungen.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "§ 7 Bekanntgabe ins Ausland",
          body: (
            <Clauses>
              <li>
                Zeugnisdaten werden nur in Staaten bekanntgegeben, die nach
                Schweizer Recht und, wo anwendbar, nach EU-Recht einen
                angemessenen Datenschutz bieten.
              </li>
              <li>
                In andere Staaten{usa ? ", heute die USA," : ""} nur mit
                geeigneten Garantien: Standardvertragsklauseln der
                EU-Kommission mit den Ergänzungen für die Schweiz oder eine
                Zertifizierung des Empfängers im Data Privacy Framework
                (Swiss-US und EU-US). Die Grundlage je Unterauftragsbearbeiter
                steht in Anhang 3.
              </li>
              <li>
                Der Kunde kann jederzeit eine Kopie der jeweiligen Garantie
                verlangen.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "§ 8 Verletzung der Datensicherheit",
          body: (
            <Clauses>
              <li>
                Erfährt advisori von einer Verletzung der Datensicherheit, die
                Zeugnisdaten des Kunden betrifft, meldet sie diese dem Kunden
                innert 24 Stunden per E-Mail an seine Admin-Personen.
              </li>
              <li>
                Die Meldung enthält, soweit bekannt: was geschehen ist, welche
                Datenarten und wie viele Personen betroffen sind, die
                wahrscheinlichen Folgen und die getroffenen Massnahmen. Was
                später bekannt wird, reicht advisori laufend nach.
              </li>
              <li>
                Die 24 Stunden lassen dem Kunden Zeit für seine eigene Meldung
                an die Aufsichtsbehörde (an den EDÖB so rasch als möglich, nach
                DSGVO innert 72 Stunden). advisori unterstützt ihn dabei.
              </li>
              <li>
                Die Meldung an Behörden und betroffene Personen ist Sache des
                Kunden, ausser er beauftragt advisori ausdrücklich damit.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "§ 9 Nachweise und Kontrollen",
          body: (
            <Clauses>
              <li>
                advisori stellt dem Kunden auf Anfrage die Informationen zur
                Verfügung, die zum Nachweis dieses Vertrags nötig sind,
                einschliesslich der Verträge mit den Unterauftragsbearbeitern.
              </li>
              <li>
                Der Kunde darf die Einhaltung einmal jährlich mit 30 Tagen
                Vorankündigung prüfen, selbst oder durch eine zur
                Verschwiegenheit verpflichtete Prüfstelle. Die Kosten trägt der
                Kunde. Bei einem konkreten Verdacht auf einen Verstoss gilt
                keine Frist.
              </li>
              <li>Kontrollen dürfen keine Daten anderer Kunden offenlegen.</li>
            </Clauses>
          ),
        },
        {
          heading: "§ 10 Vertragsende, Rückgabe und Löschung",
          body: (
            <Clauses>
              <li>
                Der Kunde kann seine Daten jederzeit selbst in der App unter
                «Daten» herunterladen: pro Firma alle ausgestellten Zeugnisse
                als PDF sowie Listen der Mitarbeitenden und Zeugnisse (CSV).
                Bis 30 Tage nach Vertragsende stellt advisori sie ihm auf
                Wunsch auch bereit.
              </li>
              <li>
                Danach löscht advisori alle Zeugnisdaten des Kunden, soweit er
                sie nicht schon selbst gelöscht hat, und bestätigt dies auf
                Wunsch schriftlich. Aus den Sicherungen verschwinden gelöschte
                Daten spätestens nach zehn Wochen; bis dahin verwendet advisori
                die Sicherungen nur, um nach einem Ausfall den Betrieb
                wiederherzustellen.
              </li>
              <li>
                <strong className={strong}>Ausnahme Register:</strong> Damit
                ausgestellte Zeugnisse prüfbar bleiben, behält advisori pro
                finalisiertem Zeugnis einen Registereintrag: Hash, Signatur,
                Ausstellungsdatum, Status und Widerruf, Name der Firma, Titel
                des Dokuments und die bestätigte Firmendomain. Name der Person
                und Zeugnistext gehören nicht dazu. Der Eintrag bleibt{" "}
                {RETENTION.registerYears} Jahre ab Ausstellung erhalten.
              </li>
              <li>
                Der Kunde kann die Löschung einzelner Registereinträge
                verlangen. Eine Prüfung findet das betreffende Zeugnis danach
                nicht mehr.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "§ 11 Haftung",
          body: (
            <p>
              Die Haftung richtet sich nach den AGB (Ziffer 8). Gegenüber
              betroffenen Personen und Behörden haftet jede Partei für ihren
              Verantwortungsbereich nach dem anwendbaren Datenschutzrecht.
            </p>
          ),
        },
        {
          heading: "§ 12 Änderungen und Schlussbestimmungen",
          body: (
            <Clauses>
              <li>
                Änderungen dieses Vertrags gelten wie Änderungen der AGB erst,
                wenn der Kunde ihnen in der App zugestimmt hat (AGB Ziffer 10).
                Für neue Unterauftragsbearbeiter gilt § 6.2.
              </li>
              <li>
                Abweichende Einzelvereinbarungen bedürfen der Schriftform;
                E-Mail genügt.
              </li>
              <li>
                Ist eine Bestimmung unwirksam, gilt an ihrer Stelle eine
                wirksame, die ihrem Zweck am nächsten kommt.
              </li>
              <li>
                Es gilt Schweizer Recht. Gerichtsstand ist, soweit gesetzlich
                zulässig, {companyInfo.jurisdiction}.
              </li>
            </Clauses>
          ),
        },
        {
          heading: "Anhang 1: Daten, betroffene Personen, Zweck",
          body: (
            <>
              <p>
                advisori bearbeitet die Daten laufend, solange der Kunde{" "}
                {domain} nutzt, und nur für den Zweck aus § 2.
              </p>
              <Table
                head={["Betroffene Personen", "Datenarten"]}
                rows={[
                  [
                    "Mitarbeitende, für die ein Zeugnis entsteht",
                    "Vor- und Nachname, Geschlecht (für die Anrede), Geburtsdatum, Abteilung, Funktion, Ein- und Austrittsdatum, Aufgaben, Austrittsgrund, bei internem Wechsel neue Firma und Funktion, Beurteilung von Leistung und Verhalten (Stufen und gewählte Sätze), Freitexte, Zeugnistext",
                  ],
                  [
                    "Vorgesetzte, die beurteilen",
                    "Name, E-Mail-Adresse, abgegebene Beurteilung mit Freitexten, Zeitpunkte von Einladung und Abgabe",
                  ],
                  [
                    "Unterzeichnende",
                    `Name, Funktion, E-Mail-Adresse, Zeitpunkt der Freigabe, IP-Adresse und Browserkennung bei der Freigabe (beide nach ${RETENTION.signoffEvidenceDays} Tagen gelöscht)`,
                  ],
                  [
                    "Benutzerinnen und Benutzer des Kunden",
                    "Name, E-Mail-Adresse, Rolle in der Organisation und pro Firma, Einladungen, Anmeldesitzungen (ohne IP-Adresse), Protokoll der Aktionen an Zeugnissen und der Löschungen (wer, was, wann)",
                  ],
                ]}
              />
              <p>
                <strong className={strong}>Art der Bearbeitung:</strong>{" "}
                Erfassen und Speichern, Versand von Beurteilungs- und
                Freigabe-Einladungen per E-Mail, Zusammensetzen des
                Zeugnistexts aus Satzbausteinen, Ausgabe als PDF,
                Versiegeln mit Hash und Signatur, Registereintrag für die
                Prüfung, Widerruf, Export und Löschen.
              </p>
              <p>
                <strong className={strong}>Besonders schützenswerte Daten</strong>{" "}
                sind nicht vorgesehen. Freitexte können sie trotzdem enthalten,
                etwa zu Gesundheit oder Strafverfahren. Ob sie ins Zeugnis
                gehören, entscheidet der Kunde (Art. 328b OR).
              </p>
            </>
          ),
        },
        {
          heading: "Anhang 2: Technische und organisatorische Massnahmen",
          body: (
            <Table
              head={["Bereich", "Massnahme"]}
              rows={[
                [
                  "Trennung der Kunden",
                  "Zeilenschutz in der Datenbank (Row Level Security): Ein Benutzer sieht nur Daten der Firmen, für die er eine Rolle hat (Admin, HR-Leitung, HR, Lesen). Versiegeln, widerrufen und exportieren können nur Admin und HR-Leitung.",
                ],
                [
                  "Anmeldung",
                  "Ohne Passwort, mit Einmal-Code oder Anmeldelink per E-Mail, betrieben von zeugnio selbst. Die Sitzung liegt in einem Cookie, das kein Skript lesen kann, und endet spätestens nach 14 Tagen. Vorgesetzte und Unterzeichnende brauchen kein Konto; ihr persönlicher Link läuft nach 14 Tagen ab.",
                ],
                [
                  "Übertragung",
                  "Nur verschlüsselt (TLS). Browser werden per HSTS auf HTTPS festgelegt.",
                ],
                [
                  "Integrität",
                  "Beim Finalisieren werden Text und Metadaten mit SHA-256 versiegelt und mit Ed25519 signiert. Die Datenbank verhindert jede spätere Änderung eines finalisierten Zeugnisses; ein Widerruf wird protokolliert.",
                ],
                [
                  "Nachvollziehbarkeit",
                  "Jede Aktion an einem Zeugnis wird mit Person und Zeitpunkt protokolliert, jede Löschung ohne Inhalte (wer, wann, wie viele Datensätze). Die Protokolle der Anwendung enthalten keine E-Mail-Adressen und Anmelde-Token, IP-Adressen nur gekürzt, und werden nach 14 Tagen gelöscht.",
                ],
                [
                  "Schutz der Website",
                  "Strikte Content Security Policy, Begrenzung der Anfragen pro Absender, Schriften und Skripte vom eigenen Server, keine Tracker und keine Werbe-Cookies.",
                ],
                [
                  "Datensparsamkeit",
                  `Bei Prüfungen auf ${domain}/verify werden nur Hash und Ergebnis gespeichert, nicht der Text des Zeugnisses. Einladungen per E-Mail nennen den Namen der Person nicht, um deren Zeugnis es geht.`,
                ],
                [
                  "Löschen",
                  "Der Kunde löscht Mitarbeitende, Firmen oder die ganze Organisation selbst in der App.",
                ],
                [
                  "Standort",
                  "Server, Datenbank und Dateien bei nine in Zürich (Rechenzentrum Zürich-Altstetten). Einzelheiten in Anhang 3.",
                ],
                [
                  "Sicherungen",
                  "Stündliche Sicherung der Datenbank, verschlüsselt (AES-256), bevor sie den Server verlässt. Eine Kopie liegt in einem zweiten Rechenzentrum von nine in Rümlang, zusätzlich sichert nine den Server täglich. Keine Sicherung bleibt länger als zehn Wochen. Ein automatischer Test spielt jede Woche eine Sicherung zurück.",
                ],
                [
                  "Zugriff durch advisori",
                  "Nur die Personen nach § 4, per SSH mit persönlichem Schlüssel.",
                ],
              ]}
            />
          ),
        },
        {
          heading: "Anhang 3: Unterauftragsbearbeiter",
          body: (
            <>
              <p>
                Der Kunde genehmigt die folgenden Unterauftragsbearbeiter mit
                der Annahme dieses Vertrags (§ 6.1). Stand der Angaben:{" "}
                {AVV_LABEL}.
              </p>
              <ul className="list-disc space-y-1.5 pl-5">
                {RECIPIENTS.map((r) => (
                  <RecipientItem key={r.name} r={r} />
                ))}
              </ul>
              {MAIL === "resend" && (
                <p>
                  <strong className={strong}>Geplant:</strong> Der
                  E-Mail-Versand wechselt zu {MAILOMAT.name} mit Versand und
                  Protokollen in der Schweiz. advisori kündigt den Wechsel nach
                  § 6.2 an.
                </p>
              )}
              <p>
                Keine Unterauftragsbearbeiter sind Dienste ohne Zugriff auf
                Zeugnisdaten (§ 6.4). Schreiben Sie uns eine E-Mail, liegt sie
                in unserem Postfach bei Microsoft 365 (siehe {privacy},
                Abschnitt 5). Schicken Sie uns darum keine Zeugnisdaten per
                E-Mail.
              </p>
            </>
          ),
        },
      ]}
    />
  );
}
