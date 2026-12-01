import Link from "next/link";
import { LegalContent } from "@/components/marketing/legal-content";
import { companyInfo } from "@/lib/legal/company-info";
import { siteConfig } from "@/lib/site-config";
import { TERMS_LABEL } from "@/lib/legal/terms";

export const metadata = { title: "AGB" };

const linkClass = "underline underline-offset-2 hover:text-petrol-700";

// TODO(Patrick): vor Live-Schaltung juristisch prüfen lassen.
export default function Page() {
  return (
    <LegalContent
      title="Allgemeine Geschäftsbedingungen"
      updated={TERMS_LABEL}
      intro={
        <>
          Diese Allgemeinen Geschäftsbedingungen (AGB) regeln die Nutzung
          von {siteConfig.domain} durch registrierte Nutzerinnen und
          Nutzer.
        </>
      }
      sections={[
        {
          heading: "1. Geltungsbereich",
          body: (
            <p>
              Diese AGB gelten für alle Verträge zwischen{" "}
              {companyInfo.legalName} („{siteConfig.name}") und
              Nutzerinnen und Nutzern von{" "}
              {siteConfig.domain}. Sie nehmen diese AGB beim ersten
              Anmelden ausdrücklich an. Wir speichern, welche Fassung Sie
              wann angenommen haben.
            </p>
          ),
        },
        {
          heading: "2. Leistungsbeschreibung",
          body: (
            <p>
              {siteConfig.name} ermöglicht die Erstellung Schweizer
              Arbeitszeugnisse, deren kryptografische Absicherung mittels
              Hash sowie deren spätere Prüfung und Analyse. Die Erstellung
              ist während der Pilotphase bis {siteConfig.pilot.endLabel}{" "}
              kostenlos. Prüfung und Analyse sind kostenpflichtige
              Leistungen; während der Beta-Phase werden sie kostenlos
              angeboten. Einzelheiten stehen in Ziffer 4.
            </p>
          ),
        },
        {
          heading: "3. Registrierung und Konto",
          body: (
            <p>
              Die Anmeldung erfolgt ohne Passwort: Sie erhalten an die
              angegebene E-Mail-Adresse einen Code oder einen Anmeldelink.
              Sie sind verpflichtet, wahre und
              vollständige Angaben zu machen und Ihr Konto vor unbefugtem
              Zugriff zu schützen.
            </p>
          ),
        },
        {
          heading: "4. Preise und Zahlung",
          body: (
            <>
              <p>
                Die Erstellung von Zeugnissen ist während der Pilotphase bis{" "}
                {siteConfig.pilot.endLabel} kostenlos. Für die Zeit danach
                können wir Preise für die Erstellung einführen. Solche Preise
                kündigen wir mindestens {siteConfig.pilot.noticeDays} Tage
                vor ihrer Geltung per E-Mail und auf {siteConfig.domain}
                /pricing an. Sie gelten für Sie erst, wenn Sie ihnen in der
                App ausdrücklich zugestimmt haben. Stimmen Sie nicht zu,
                entstehen Ihnen keine Kosten, und Sie können Ihr Konto
                kündigen (Ziffer 9). Für Zeugnisse, die Sie vorher erstellt
                haben, fallen nachträglich keine Kosten an.
              </p>
              <p>
                Während der Beta-Phase sind Prüfung und Analyse kostenlos
                nutzbar; ein regulärer Preis wird erst nach Ende der
                Beta-Phase und mit vorheriger Ankündigung erhoben.
              </p>
              <p>
                Die aktuell gültigen Preise sind auf {siteConfig.domain}
                /pricing ausgewiesen. Alle Preise verstehen sich, sofern nicht
                anders angegeben, in Schweizer Franken.
              </p>
            </>
          ),
        },
        {
          heading: "5. Verantwortung für Zeugnisinhalte",
          body: (
            <p>
              {siteConfig.name} stellt die technische Plattform zur
              Erstellung von Arbeitszeugnissen zur Verfügung. Die
              Verantwortung für Wahrheit, Vollständigkeit und
              arbeitsrechtliche Zulässigkeit der erfassten Inhalte liegt
              ausschliesslich beim ausstellenden Arbeitgeber.
            </p>
          ),
        },
        {
          heading: "6. Nutzungspflichten",
          body: (
            <p>
              Sie verpflichten sich, die Plattform nicht missbräuchlich zu
              nutzen, insbesondere keine falschen Identitäten anzugeben,
              keine Rechte Dritter zu verletzen und die Plattform nicht für
              rechtswidrige Zwecke einzusetzen.
            </p>
          ),
        },
        {
          heading: "7. Verfügbarkeit",
          body: (
            <p>
              Wir bemühen uns um eine hohe Verfügbarkeit der Plattform,
              können diese jedoch insbesondere während der Beta-Phase nicht
              garantieren. Wartungsarbeiten und Unterbrechungen sind
              möglich.
            </p>
          ),
        },
        {
          heading: "8. Haftung",
          body: (
            <p>
              Wir haften nur für Schäden, die auf grobe Fahrlässigkeit oder
              Vorsatz zurückzuführen sind. Für die inhaltliche Richtigkeit
              der von Nutzenden erfassten Zeugnistexte übernehmen wir keine
              Haftung.
            </p>
          ),
        },
        {
          heading: "9. Kündigung",
          body: (
            <p>
              Sie können Ihr Konto jederzeit ohne Angabe von Gründen löschen,
              selbst in der App unter «Daten» oder auf Anfrage bei uns. Ist
              Ihr Konto die letzte Admin-Person einer Organisation, bestimmen
              Sie vorher eine andere Admin-Person oder löschen die
              Organisation. Ausgestellte Zeugnisse bleiben danach prüfbar,
              wie in der Datenschutzerklärung beschrieben. Wir behalten uns
              vor, Konten bei Verstoss gegen diese AGB zu sperren oder zu
              löschen.
            </p>
          ),
        },
        {
          heading: "10. Änderungen dieser AGB",
          body: (
            <p>
              Wir können diese AGB anpassen. Eine neue Fassung gilt für Sie,
              sobald Sie ihr in der App zugestimmt haben; bis dahin gilt die
              Fassung, die Sie zuletzt angenommen haben. Ohne Zustimmung
              können Sie die App nicht weiter nutzen, Ihr Konto aber
              jederzeit kündigen (Ziffer 9). Neue Preise kündigen wir
              zusätzlich vorher an (Ziffer 4).
            </p>
          ),
        },
        {
          heading: "11. Datenschutz und Auftragsbearbeitung",
          body: (
            <>
              <p>
                Wie wir Personendaten bearbeiten, beschreibt die{" "}
                <Link href="/legal/privacy" className={linkClass}>
                  Datenschutzerklärung
                </Link>
                . Zeugnisdaten bearbeiten wir im Auftrag der Firma oder
                Organisation, für die Sie {siteConfig.name} nutzen. Dafür gilt
                der{" "}
                <Link href="/legal/avv" className={linkClass}>
                  Auftragsbearbeitungsvertrag
                </Link>{" "}
                (AVV). Er ist Bestandteil dieser AGB und geht ihnen bei
                Widersprüchen zum Datenschutz vor.
              </p>
              <p>
                Nehmen Sie diese AGB für eine Firma oder Organisation an,
                bestätigen Sie damit, dazu berechtigt zu sein. Der AVV gilt
                dann zwischen uns und dieser Firma oder Organisation.
              </p>
            </>
          ),
        },
        {
          heading: "12. Anwendbares Recht und Gerichtsstand",
          body: (
            <p>
              Es gilt Schweizer Recht. Gerichtsstand ist, soweit gesetzlich
              zulässig, {companyInfo.jurisdiction}.
            </p>
          ),
        },
      ]}
    />
  );
}
