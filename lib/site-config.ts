// Registrierung offen (Entscheid 28.10.2026): Gratis-Erstellung für alle ist der
// Motor des Modells. Schutz gegen Fälscher ist nicht die Hürde beim Anmelden,
// sondern die Anzeige «Aussteller bestätigt / nicht bestätigt» auf /verify.
// Schliessen ginge über `false`: Start-Knöpfe führen dann zur Kontaktseite, der
// Anmeldelink geht nur an bestehende Konten.
// Der Schalter wirkt auch serverseitig: auth_request_login und
// auth.open_session (906) legen bei
// «false» niemanden an. Ein neues Konto entsteht dann mit einer Zeile in
// auth.users (psql auf advisori01, Adresse klein geschrieben); der Trigger
// on_auth_user_created legt das Profil an.
const signupOpen = true;

export const siteConfig = {
  name: "zeugnio",
  domain: "zeugnio.ch",
  url: "https://zeugnio.ch",
  tagline: "Arbeitszeugnisse komplett neu gedacht.",
  subtagline: "Erstellen. Absichern. Prüfen. Verstehen.",
  description:
    "Erstellen Sie Schweizer Arbeitszeugnisse kostenlos, sichern Sie diese mit einem kryptografischen Hash ab und machen Sie Zeugnisse später überprüfbar und verständlich.",
  contact: {
    email: "info@advisori.ch",
  },
  signup: {
    open: signupOpen,
    cta: signupOpen
      ? { href: "/app/certificates/new", label: "Kostenlos starten" }
      : { href: "/contact", label: "Zugang anfragen" },
    note: "Während der Pilotphase richten wir den Zugang für jede Firma persönlich ein.",
  },
  /**
   * Pilotphase (Entscheid 3.11.2026, Texte umgestellt 30.11.2026): Die
   * Erstellung ist bis `endLabel` kostenlos. Preise danach kündigen wir
   * mindestens `noticeDays` Tage vorher an, und sie gelten erst nach
   * Zustimmung in der App (AGB Ziff. 4 und 10). Nicht mehr «dauerhaft» oder
   * «unbegrenzt kostenlos» schreiben: Das widerspräche dem geplanten Abo
   * (UWG Art. 3 Abs. 1 lit. b).
   * Ändert sich das Ende, hier nachführen UND die AGB-Fassung in
   * lib/legal/terms.ts erhöhen. Nach dem Ende alle Stellen mit «kostenlos»
   * prüfen (Hero, CTA, FAQ, Preise, Metadaten).
   */
  pilot: {
    endIso: "2027-03-31",
    endLabel: "31. März 2027",
    noticeDays: 30,
  },
  prices: {
    create: { amount: 0, label: "CHF 0", note: "Kostenlos bis 31. März 2027" },
    verify: { amount: 19.9, label: "CHF 19.90", note: "Pro Prüfung" },
    analyse: { amount: 29.9, label: "CHF 29.90", note: "Pro Zeugnis" },
    premium: { amount: 39.9, label: "CHF 39.90", note: "Echtheit + Analyse" },
    company: { amount: 49, label: "ab CHF 49 / Monat", note: "Firmenpaket" },
  },
} as const;

export type SiteConfig = typeof siteConfig;
