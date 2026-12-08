/**
 * Künstliche Testdaten für die lokale Testdatenbank (Plan 2026-12-07, Baustein B2).
 *
 *   npx tsx scripts/seed-testdaten.ts             Daten erzeugen und einspielen
 *   npx tsx scripts/seed-testdaten.ts --nur-sql   nur seed.sql schreiben, nichts einspielen
 *   npx tsx scripts/seed-testdaten.ts --pruefen   versiegelte Zeugnisse nachprüfen (Hash,
 *                                                 Signatur, PDF-Rundlauf wie /api/verify)
 *   npx tsx scripts/seed-testdaten.ts --pruefen --ohne-pdf   dasselbe ohne PDF-Rundlauf
 *
 * Normalerweise ruft `node scripts/testdb.mjs daten` (bzw. `neu`) dieses Skript auf.
 *
 * WAS ES TUT
 *   1. Verbindet sich fest mit 127.0.0.1:54329, Datenbank zeugnio_test, Benutzer
 *      nmd_zeugnio, und bricht ab, wenn die Datenbank anders heisst, auf einem anderen
 *      Port läuft oder schon Daten enthält. DATABASE_URL, PG* und alle anderen
 *      Umgebungsvariablen zählen nicht.
 *   2. Holt die aktiven Bausteine (phrase_blocks) als JSON.
 *   3. Erzeugt daraus mit festem Startwert immer dieselben Daten und schreibt sie als
 *      lesbare SQL-Datei nach $TESTDB_HOME/seed.sql.
 *   4. Spielt die Datei in EINER Transaktion als nmd_zeugnio ein (scheitert etwas,
 *      bleibt die Datenbank leer).
 *   5. Schreibt $TESTDB_HOME/testkonten.txt (Konten, Rollen, Firmen, offene Links).
 *
 * NUR KÜNSTLICHE DATEN. Firmen tragen «(Test)» im Namen, Adressen enden auf
 * @test.zeugnio.ch, Telefonnummern beginnen mit +41 99, IP-Adressen stammen aus dem
 * Dokumentationsnetz 192.0.2.0/24 (TEST-NET-1). Nichts aus der Produktion.
 *
 * ZEITEN
 *   Zeitstempel stehen in seed.sql als `now() - interval '…'`. Die Datei bleibt damit
 *   von Lauf zu Lauf Byte für Byte gleich, und die Daten sind trotzdem immer frisch: Die
 *   Zeitreihen in auswertung.* decken die letzten 16 Wochen ab, offene Einladungen sind
 *   noch offen, abgelaufene abgelaufen, egal an welchem Tag neu aufgebaut wird.
 *   Kalenderdaten, die IM Zeugnistext stehen (Eintritt, Austritt, Ausstellungsdatum),
 *   hängen dagegen am festen Bezugsdatum BEZUG: Sie gehören zum Siegel, und ein Hash
 *   über einen Text mit dem heutigen Datum wäre jeden Tag ein anderer.
 *
 * VERSIEGELTE ZEUGNISSE SIND ECHT
 *   Text aus generateCertificate() mit den echten Bausteinen, Hash v3 und Ed25519-
 *   Signatur mit dem Testschlüssel aus $TESTDB_HOME/.env, Belegung wie in
 *   app/api/certificates/[id]/finalize/route.ts. Die Test-App erkennt ein daraus
 *   erzeugtes PDF auf /verify als echt; ein PDF aus der Produktion erkennt sie nicht.
 *
 * UMGEBUNG
 *   TESTDB_HOME   Ordner der Testinstanz (Standard: $HOME/zeugnio-test). Daraus liest das
 *                 Skript in .env nur ZEUGNIO_SIGNING_PRIVATE_KEY und
 *                 ZEUGNIO_SIGNING_PUBLIC_KEYS.
 *   TESTDB_PORT   nur für die Entwicklung dieses Skripts gegen einen Wegwerf-Cluster
 *                 (Standard 54329). Der Datenbankname bleibt immer zeugnio_test.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { SKILLS, type SkillMeta } from "../lib/phrases/skills";
import {
  generateCertificate,
  type CertificateData,
  type EmployeeData,
  type Evaluation,
  type PhraseBlock,
} from "../lib/phrases/engine";
import { deriveLegacyType } from "../lib/phrases/schlusssaetze";
import {
  CURRENT_HASH_VERSION,
  canonicalizeForHash,
  canonicalizeForHashV3,
  decodeMetaBlock,
  decodeSignatureBlock,
  extractBodyBetweenSentinels,
  extractMetaBetweenSentinels,
  extractSignatureBetweenSentinels,
  hashBodyMetaV2,
  hashBodyMetaV3,
  sha256,
  toMetaFields,
  type CertificateMetaFields,
} from "../lib/hash/canonicalize";
import { resolveSignatories } from "../lib/certificate/signatories";
import { certificateTypeLabel } from "../lib/certificate/certificate-title";
import { certificateTextHash } from "../lib/certificate/signoff-binding";
import { activeKeyId, signCertificateHash, verifyCertificateSignature } from "../lib/crypto/signing";
import { TERMS_HISTORY, TERMS_VERSION } from "../lib/legal/terms";
import { hashLinkToken } from "../lib/link-token";

// ============================================================================
// Feste Werte
// ============================================================================

/** Startwert des Zufallsgenerators. Ändern = andere (aber wieder feste) Daten. */
const STARTWERT = 20261207;
/** Bezugsdatum für Kalenderdaten im Zeugnistext (siehe Kopf, «Zeiten»). */
const BEZUG = "2026-12-07";
const DB_HOST = "127.0.0.1";
const DB_NAME = "zeugnio_test";
const DB_USER = "nmd_zeugnio";
const STANDARD_PORT = 54329;
const APP_URL = "http://localhost:3100";
/** Zeitraum der Zeitreihen in Tagen (16 Wochen). */
const SPANNE_TAGE = 112;

// ============================================================================
// Aufruf
// ============================================================================

const BEKANNTE_OPTIONEN = ["--pruefen", "--nur-sql", "--ohne-pdf", "--hilfe"];
const args = process.argv.slice(2);
for (const a of args) {
  if (!BEKANNTE_OPTIONEN.includes(a)) {
    console.error(`Unbekannte Option: ${a}\nErlaubt: ${BEKANNTE_OPTIONEN.join(", ")}`);
    process.exit(2);
  }
}
if (args.includes("--hilfe")) {
  console.log(
    "npx tsx scripts/seed-testdaten.ts [--nur-sql | --pruefen [--ohne-pdf]]\n" +
      "Siehe Kopf der Datei. Normalerweise über: node scripts/testdb.mjs daten",
  );
  process.exit(0);
}
const MODUS_PRUEFEN = args.includes("--pruefen");
const NUR_SQL = args.includes("--nur-sql");
const OHNE_PDF = args.includes("--ohne-pdf");

function fail(message: string): never {
  console.error(`\n[seed-testdaten] Abbruch: ${message}`);
  process.exit(1);
}

const TESTDB_HOME = path.resolve(process.env.TESTDB_HOME?.trim() || path.join(homedir(), "zeugnio-test"));
const PORT = (() => {
  const raw = process.env.TESTDB_PORT?.trim();
  if (!raw) return STANDARD_PORT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) fail(`TESTDB_PORT ungültig: ${raw}`);
  return n;
})();

// ============================================================================
// .env der Testinstanz (nur die Signaturschlüssel)
// ============================================================================

const ENV_KEYS = ["ZEUGNIO_SIGNING_PRIVATE_KEY", "ZEUGNIO_SIGNING_PUBLIC_KEYS"] as const;

function loadTestEnv(): void {
  // Was immer in der Shell oder in .env.local steht: Es zählt nur die .env der Testinstanz.
  for (const k of ENV_KEYS) delete process.env[k];
  const file = path.join(TESTDB_HOME, ".env");
  if (!existsSync(file)) {
    fail(`${file} fehlt. Zuerst die Testinstanz aufbauen: node scripts/testdb.mjs aufbau`);
  }
  for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    if (!(ENV_KEYS as readonly string[]).includes(key)) continue;
    let value = m[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value.replace(/\\n/g, "\n");
  }
  if (!activeKeyId()) {
    fail(
      `In ${file} fehlt ein gültiger ZEUGNIO_SIGNING_PRIVATE_KEY (Ed25519, Format wie ` +
        "scripts/generate-signing-key.ts). Ohne ihn wären die Zeugnisse nicht signiert.",
    );
  }
}

// ============================================================================
// psql
// ============================================================================

const PSQL = (() => {
  const local = path.join(homedir(), "tools", "pgsql", "bin", process.platform === "win32" ? "psql.exe" : "psql");
  return existsSync(local) ? local : "psql";
})();

function psqlEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Keine Verbindungsangabe aus der Umgebung: PGHOST, PGPASSWORD, PGSERVICE, DATABASE_URL …
    if (/^PG/i.test(k) || /DATABASE_URL|DATA_API_URL/i.test(k) || k.startsWith("ZEUGNIO_")) continue;
    env[k] = v;
  }
  env.PGCLIENTENCODING = "UTF8";
  env.PGCONNECT_TIMEOUT = "10";
  // Eine ~/.pgpass mit einem Prod-Passwort soll hier nie greifen (Datei gibt es nicht).
  env.PGPASSFILE = path.join(TESTDB_HOME, ".kein-pgpass");
  return env;
}

function psql(extraArgs: string[], input: string): string {
  const r = spawnSync(
    PSQL,
    ["-h", DB_HOST, "-p", String(PORT), "-U", DB_USER, "-d", DB_NAME, "-X", "-w", "-v", "ON_ERROR_STOP=1", ...extraArgs],
    { input, env: psqlEnv() as NodeJS.ProcessEnv, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, windowsHide: true },
  );
  if (r.error) fail(`psql nicht startbar (${PSQL}): ${r.error.message}`);
  if (r.status !== 0) {
    const msg = (r.stderr || "").split(/\r?\n/).filter((l) => /ERROR|FATAL|FEHLER|psql:/.test(l)).slice(0, 8).join("\n");
    fail(`psql meldet einen Fehler:\n${msg || (r.stderr || "").trim()}`);
  }
  return r.stdout;
}

function query(sql: string): string {
  return psql(["-q", "-A", "-t", "-f", "-"], sql).trim();
}

function queryJson<T>(sql: string): T {
  const out = query(sql);
  try {
    return JSON.parse(out) as T;
  } catch {
    fail(`Antwort der Datenbank ist kein JSON (erste Zeichen: ${out.slice(0, 80)})`);
  }
}

/** Schutzgeländer: nur zeugnio_test auf dem erwarteten Port. */
function pruefeZiel(): void {
  const [db, port] = query("select current_database() || '|' || inet_server_port();").split("|");
  if (db !== DB_NAME || Number(port) !== PORT) {
    fail(`Verbunden mit ${db} auf Port ${port}, erwartet ${DB_NAME} auf ${PORT}. Nichts verändert.`);
  }
}

// ============================================================================
// Zufall, IDs, Zeiten, SQL-Werte
// ============================================================================

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(STARTWERT);
const zwischen = (a: number, b: number) => a + (b - a) * rnd();
const ganz = (a: number, b: number) => Math.floor(zwischen(a, b + 1));
function waehle<T>(list: readonly T[]): T {
  return list[Math.floor(rnd() * list.length)];
}
function mische<T>(list: readonly T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Feste UUID je Tabelle und Nummer: 5eedTT00-0000-4000-8000-NNNNNNNNNNNN.
 * Das Präfix «5eed» kollidiert nicht mit den festen IDs der scripts/test-*.sql.
 */
const T = {
  user: 0x01, org: 0x02, firma: 0x03, person: 0x04, zeugnis: 0x05, einladung: 0x06,
  bewertung: 0x07, freigabe: 0x08, pruefung: 0x09, agb: 0x0a, audit: 0x0b, domain: 0x0c,
  badge: 0x0d, orgEinladung: 0x0e, sitzung: 0x0f, anmeldung: 0x10,
} as const;
function uid(table: number, n: number): string {
  return `5eed${table.toString(16).padStart(2, "0")}00-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

/** Fester Text → SHA-256 hex (Token-Hashes, Sitzungs-HMAC-Platzhalter). */
const hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
/** Fester, gültig geformter Link-Token (43 Zeichen base64url). */
const linkToken = (s: string) => createHash("sha256").update(`zeugnio-seed:${s}`, "utf8").digest("base64url");

/** Zeitpunkt «vor x Tagen» (negativ = in der Zukunft) als SQL. Minuten genau. */
function zeit(tageVorher: number): string {
  const min = Math.round(tageVorher * 1440);
  return min >= 0 ? `now() - interval '${min} minutes'` : `now() + interval '${-min} minutes'`;
}

const BEZUG_MS = Date.UTC(Number(BEZUG.slice(0, 4)), Number(BEZUG.slice(5, 7)) - 1, Number(BEZUG.slice(8, 10)));
/** Kalenderdatum BEZUG minus n Tage, als JJJJ-MM-TT. */
function datum(tageVorher: number): string {
  return new Date(BEZUG_MS - Math.round(tageVorher) * 86_400_000).toISOString().slice(0, 10);
}
/** Letzter Tag des Monats, in dem `iso` liegt. */
function monatsende(iso: string): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function monatsanfang(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}
function jahreZurueck(iso: string, jahre: number): string {
  return `${Number(iso.slice(0, 4)) - jahre}${iso.slice(4)}`;
}

/** «Thomas Brändli» → «thomas.braendli» (für Adressen unter @test.zeugnio.ch). */
function slug(s: string): string {
  return s.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "");
}

function q(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}
const qa = (list: string[]) => (list.length ? `array[${list.map(q).join(", ")}]::text[]` : `'{}'::text[]`);
const qj = (o: unknown) => `${q(JSON.stringify(o))}::jsonb`;
/** Zeitspalte: Zahl = Tage vorher, null bleibt null. */
const qt = (tage: number | null | undefined) => (tage === null || tage === undefined ? "null" : zeit(tage));

const sql: string[] = [];
function abschnitt(titel: string) {
  sql.push("", `-- ${"-".repeat(76)}`, `-- ${titel}`, `-- ${"-".repeat(76)}`);
}
function insert(table: string, cols: string[], rows: string[][]) {
  if (rows.length === 0) return;
  sql.push(`insert into ${table} (${cols.join(", ")}) values`);
  sql.push(rows.map((r) => `  (${r.join(", ")})`).join(",\n") + ";");
}

// ============================================================================
// Stammdaten: Organisationen, Konten, Firmen
// ============================================================================

type Zugang = "hr_leitung" | "hr" | "lesen";

interface Organisation {
  key: string;
  n: number;
  name: string;
  inviteDomainOnly: boolean;
  fremd: boolean;
  alter: number;
}

interface Konto {
  key: string;
  n: number;
  email: string;
  vorname: string;
  nachname: string;
  org: string;
  orgRolle: "admin" | "mitglied";
  deaktiviertVor?: number;
  alter: number;
  agb: string[];
  sitzung: "aktiv" | "abgelaufen" | null;
  firmen: { firma: string; zugang: Zugang; seal?: boolean; team?: boolean; firmendaten?: boolean }[];
  beschreibung: string;
}

interface Firma {
  key: string;
  n: number;
  org: string;
  name: string;
  branche: Branche;
  adresse: string;
  plz: string;
  ort: string;
  telefon: string;
  email: string;
  website: string;
  sig1: [string, string];
  sig2: [string, string];
  fusszeile: string | null;
  beschrieb: string | null;
  akzent: string | null;
  schrift: string | null;
  echtheitsblock: boolean;
  vorgabeTyp: "schluss" | "zwischen" | "arbeitsbestaetigung" | null;
  vorgabeWert: "standard" | "wertschaetzender" | "top" | null;
  vorgabeBedauern: boolean;
  personen: number;
  zeugnisse: number;
  alter: number;
  domain: { domain: string; method: "dns" | "email"; status: "verified" | "email_confirmed" | "pending" | "failed" } | null;
}

const ORGS: Organisation[] = [
  { key: "O1", n: 1, name: "Musterberg Gruppe (Test)", inviteDomainOnly: true, fremd: false, alter: 112 },
  { key: "O2", n: 2, name: "Mustersee Treuhand (Test)", inviteDomainOnly: false, fremd: false, alter: 96 },
  { key: "O3", n: 3, name: "Musterwald Logistik (Test), Fremd", inviteDomainOnly: false, fremd: true, alter: 70 },
];

const AGB_ALT = TERMS_HISTORY.map((h) => h.version).filter((v) => v < TERMS_VERSION).sort();
const AGB_VORHER = AGB_ALT[AGB_ALT.length - 1] ?? "2026-11-30";

const KONTEN: Konto[] = [
  {
    key: "u1", n: 1, email: "mb.admin@test.zeugnio.ch", vorname: "Corinne", nachname: "Aebersold",
    org: "O1", orgRolle: "admin", alter: 112, agb: [AGB_VORHER, TERMS_VERSION], sitzung: "aktiv", firmen: [],
    beschreibung: "Admin der Organisation Musterberg: alle drei Firmen, alle Rechte",
  },
  {
    key: "u2", n: 2, email: "mb.hrleitung@test.zeugnio.ch", vorname: "Marco", nachname: "Lüthi",
    org: "O1", orgRolle: "mitglied", alter: 108, agb: [AGB_VORHER, TERMS_VERSION], sitzung: "aktiv",
    firmen: [{ firma: "F1", zugang: "hr_leitung" }, { firma: "F2", zugang: "hr_leitung" }],
    beschreibung: "HR-Leitung: bearbeitet, versiegelt und widerruft",
  },
  {
    key: "u3", n: 3, email: "mb.hr@test.zeugnio.ch", vorname: "Nina", nachname: "Gisler",
    org: "O1", orgRolle: "mitglied", alter: 104, agb: [TERMS_VERSION], sitzung: "aktiv",
    firmen: [{ firma: "F1", zugang: "hr" }, { firma: "F3", zugang: "hr" }],
    beschreibung: "HR: bearbeitet, versiegelt nicht",
  },
  {
    key: "u4", n: 4, email: "mb.lesen@test.zeugnio.ch", vorname: "Reto", nachname: "Imhof",
    org: "O1", orgRolle: "mitglied", alter: 90, agb: [AGB_VORHER], sitzung: null,
    firmen: [{ firma: "F1", zugang: "lesen" }, { firma: "F2", zugang: "lesen" }],
    beschreibung: "Lesen: sieht alles, ändert nichts; hat nur der älteren AGB-Fassung zugestimmt",
  },
  {
    key: "u5", n: 5, email: "mb.fein@test.zeugnio.ch", vorname: "Seraina", nachname: "Caflisch",
    org: "O1", orgRolle: "mitglied", alter: 76, agb: [TERMS_VERSION], sitzung: "abgelaufen",
    firmen: [
      { firma: "F2", zugang: "hr", seal: true, team: true },
      { firma: "F3", zugang: "hr_leitung", seal: false, firmendaten: true },
    ],
    beschreibung:
      "Feinrechte: in der Revision HR mit Versiegeln und Team verwalten, im Lohnbüro HR-Leitung ohne Versiegeln, mit Firmendaten",
  },
  {
    key: "u6", n: 6, email: "mb.deaktiviert@test.zeugnio.ch", vorname: "Urs", nachname: "Zumbühl",
    org: "O1", orgRolle: "mitglied", deaktiviertVor: 21, alter: 100, agb: [AGB_VORHER], sitzung: "abgelaufen",
    firmen: [{ firma: "F1", zugang: "hr" }],
    beschreibung: "deaktiviert seit drei Wochen (Firmenzugang steht noch, wirkt aber nicht)",
  },
  {
    key: "u7", n: 7, email: "ms.admin@test.zeugnio.ch", vorname: "Lea", nachname: "Fankhauser",
    org: "O2", orgRolle: "admin", alter: 96, agb: [AGB_VORHER, TERMS_VERSION], sitzung: "aktiv", firmen: [],
    beschreibung: "Admin der Organisation Mustersee",
  },
  {
    key: "u8", n: 8, email: "ms.hr@test.zeugnio.ch", vorname: "Fabian", nachname: "Odermatt",
    org: "O2", orgRolle: "mitglied", alter: 88, agb: [TERMS_VERSION], sitzung: null,
    firmen: [{ firma: "F4", zugang: "hr_leitung" }, { firma: "F5", zugang: "hr" }],
    beschreibung: "HR-Leitung in der Treuhand, HR in den Immobilien",
  },
  {
    key: "u9", n: 9, email: "mw.admin@test.zeugnio.ch", vorname: "Mirjam", nachname: "Kälin",
    org: "O3", orgRolle: "admin", alter: 70, agb: [TERMS_VERSION], sitzung: "aktiv", firmen: [],
    beschreibung: "Admin der Fremd-Organisation: darf von Musterberg und Mustersee nichts sehen",
  },
  {
    key: "u10", n: 10, email: "mw.hr@test.zeugnio.ch", vorname: "Jonas", nachname: "Wyrsch",
    org: "O3", orgRolle: "mitglied", alter: 52, agb: [TERMS_VERSION], sitzung: null,
    firmen: [{ firma: "F6", zugang: "hr" }],
    beschreibung: "HR in der Fremd-Organisation",
  },
];

type Branche = "treuhand" | "revision" | "lohn" | "immobilien" | "logistik";

const FIRMEN: Firma[] = [
  {
    key: "F1", n: 1, org: "O1", name: "Musterberg Treuhand AG (Test)", branche: "treuhand",
    adresse: "Musterstrasse 12", plz: "8001", ort: "Zürich", telefon: "+41 99 100 10 00",
    email: "info.musterberg@test.zeugnio.ch", website: "https://musterberg.test.zeugnio.ch",
    sig1: ["Corinne Aebersold", "Geschäftsführerin"], sig2: ["Marco Lüthi", "Leiter Personal"],
    fusszeile: "Musterberg Treuhand AG (Test) · Musterstrasse 12 · 8001 Zürich · Testdaten",
    beschrieb:
      "Die Musterberg Treuhand AG (Test) ist ein erfundenes Treuhandunternehmen mit rund 40 Mitarbeitenden. Sie betreut KMU in Buchhaltung, Steuern und Lohnadministration.",
    akzent: "#1f5f6b", schrift: null, echtheitsblock: true, vorgabeTyp: "schluss", vorgabeWert: "wertschaetzender",
    vorgabeBedauern: true, personen: 12, zeugnisse: 19, alter: 111,
    domain: { domain: "test.zeugnio.ch", method: "dns", status: "verified" },
  },
  {
    key: "F2", n: 2, org: "O1", name: "Musterberg Revision AG (Test)", branche: "revision",
    adresse: "Probeweg 3", plz: "8400", ort: "Winterthur", telefon: "+41 99 100 20 00",
    email: "revision.musterberg@test.zeugnio.ch", website: "https://revision.musterberg.test.zeugnio.ch",
    sig1: ["Marco Lüthi", "Leiter Personal"], sig2: ["Daniel Rüegsegger", "Leiter Revision"],
    fusszeile: null, beschrieb: null, akzent: null, schrift: "zeugnix-serif", echtheitsblock: true,
    vorgabeTyp: null, vorgabeWert: null, vorgabeBedauern: false, personen: 8, zeugnisse: 12, alter: 105,
    domain: { domain: "revision.musterberg.test.zeugnio.ch", method: "dns", status: "pending" },
  },
  {
    key: "F3", n: 3, org: "O1", name: "Musterberg Lohn GmbH (Test)", branche: "lohn",
    adresse: "Beispielgasse 7", plz: "6300", ort: "Zug", telefon: "+41 99 100 30 00",
    email: "lohn.musterberg@test.zeugnio.ch", website: "https://lohn.musterberg.test.zeugnio.ch",
    sig1: ["Seraina Caflisch", "Leiterin Lohnbüro"], sig2: ["", ""],
    fusszeile: null, beschrieb: null, akzent: null, schrift: null, echtheitsblock: false,
    vorgabeTyp: "zwischen", vorgabeWert: "standard", vorgabeBedauern: false, personen: 6, zeugnisse: 9, alter: 98,
    domain: null,
  },
  {
    key: "F4", n: 4, org: "O2", name: "Mustersee Treuhand AG (Test)", branche: "treuhand",
    adresse: "Seeweg 21", plz: "6003", ort: "Luzern", telefon: "+41 99 200 10 00",
    email: "info.mustersee@test.zeugnio.ch", website: "https://mustersee.test.zeugnio.ch",
    sig1: ["Lea Fankhauser", "Geschäftsführerin"], sig2: ["Fabian Odermatt", "Leiter HR"],
    fusszeile: "Mustersee Treuhand AG (Test) · Mitglied keines Verbands · Testdaten",
    beschrieb:
      "Die Mustersee Treuhand AG (Test) ist ein erfundenes Treuhandbüro in Luzern. Sie führt Mandate für Gewerbe, Gastronomie und Privatpersonen.",
    akzent: null, schrift: null, echtheitsblock: true, vorgabeTyp: null, vorgabeWert: "standard",
    vorgabeBedauern: false, personen: 8, zeugnisse: 12, alter: 95,
    domain: { domain: "test.zeugnio.ch", method: "email", status: "email_confirmed" },
  },
  {
    key: "F5", n: 5, org: "O2", name: "Mustersee Immobilien GmbH (Test)", branche: "immobilien",
    adresse: "Seeweg 23", plz: "6003", ort: "Luzern", telefon: "+41 99 200 20 00",
    email: "immobilien.mustersee@test.zeugnio.ch", website: "https://immobilien.mustersee.test.zeugnio.ch",
    sig1: ["Lea Fankhauser", "Geschäftsführerin"], sig2: ["Petra Arnold", "Leiterin Bewirtschaftung"],
    fusszeile: null, beschrieb: null, akzent: "#7a3b12", schrift: null, echtheitsblock: true,
    vorgabeTyp: null, vorgabeWert: null, vorgabeBedauern: false, personen: 5, zeugnisse: 8, alter: 80,
    domain: { domain: "immobilien.mustersee.test.zeugnio.ch", method: "dns", status: "failed" },
  },
  {
    key: "F6", n: 6, org: "O3", name: "Musterwald Logistik AG (Test)", branche: "logistik",
    adresse: "Waldstrasse 5", plz: "3011", ort: "Bern", telefon: "+41 99 300 10 00",
    email: "info.musterwald@test.zeugnio.ch", website: "https://musterwald.test.zeugnio.ch",
    sig1: ["Mirjam Kälin", "Geschäftsführerin"], sig2: ["Jonas Wyrsch", "HR-Fachmann"],
    fusszeile: null, beschrieb: null, akzent: null, schrift: null, echtheitsblock: true,
    vorgabeTyp: null, vorgabeWert: null, vorgabeBedauern: false, personen: 6, zeugnisse: 10, alter: 69,
    domain: null,
  },
];

const orgOf = (key: string) => ORGS.find((o) => o.key === key)!;
const firmaOf = (key: string) => FIRMEN.find((f) => f.key === key)!;
const kontoOf = (key: string) => KONTEN.find((k) => k.key === key)!;
const name = (k: Konto) => `${k.vorname} ${k.nachname}`;

/** Wer in einer Firma bearbeiten darf (Admin der Organisation immer). */
function bearbeitende(firma: Firma): Konto[] {
  const admins = KONTEN.filter((k) => k.org === firma.org && k.orgRolle === "admin");
  const mitglieder = KONTEN.filter(
    (k) => !k.deaktiviertVor && k.firmen.some((f) => f.firma === firma.key && f.zugang !== "lesen"),
  );
  return [...mitglieder, ...admins];
}
/** Wer in einer Firma versiegeln darf (Rolle und Feinrecht wie 035). */
function versiegelnde(firma: Firma): Konto[] {
  const admins = KONTEN.filter((k) => k.org === firma.org && k.orgRolle === "admin");
  const mitglieder = KONTEN.filter((k) => {
    if (k.deaktiviertVor) return false;
    const z = k.firmen.find((f) => f.firma === firma.key);
    if (!z || z.zugang === "lesen") return false;
    if (z.seal !== undefined) return z.seal;
    return z.zugang === "hr_leitung";
  });
  return [...mitglieder, ...admins];
}

// ============================================================================
// Namen, Funktionen, Aufgaben
// ============================================================================

const VORNAMEN = {
  f: ["Laura", "Sarah", "Andrea", "Sandra", "Melanie", "Julia", "Martina", "Tanja", "Rahel", "Claudia",
      "Simone", "Barbara", "Fabienne", "Jasmin", "Nadja", "Ramona", "Carmen", "Daniela", "Larissa", "Michelle",
      "Stefanie", "Manuela", "Bettina", "Selina"],
  m: ["Luca", "Noah", "Simon", "Lukas", "Fabio", "Dominik", "Michael", "Roman", "Pascal", "Thomas",
      "Adrian", "Stefan", "Matthias", "Raphael", "Kevin", "Samuel", "Florian", "Benjamin", "Sandro", "Christian",
      "Philipp", "Andreas", "Ivan", "Mario"],
  d: ["Kim", "Robin", "Alex", "Sascha", "Noa", "Andrin"],
};
const NACHNAMEN = [
  "Ammann", "Bachmann", "Baumgartner", "Berger", "Bieri", "Blaser", "Bucher", "Bühler", "Burri", "Christen",
  "Egli", "Felber", "Frei", "Gasser", "Graf", "Gut", "Hofer", "Hug", "Inderbitzin", "Jost",
  "Kaufmann", "Kunz", "Lehmann", "Liechti", "Marti", "Moser", "Muff", "Näf", "Oberholzer", "Pfister",
  "Rohrer", "Roth", "Schär", "Schmid", "Schnyder", "Sigrist", "Stalder", "Stocker", "Studer", "Suter",
  "Tschanz", "Ulrich", "Vogt", "Walther", "Wenger", "Widmer", "Wyss", "Zaugg", "Zehnder", "Zürcher",
];
/** Vorgesetzte (beurteilen per Link): nur Adressen, keine Konten. */
const FK_NAMEN = [
  ["Beatrice", "Hasler"], ["Thomas", "Kägi"], ["Gabriela", "Steiner"], ["René", "Furrer"],
  ["Monika", "Bärtschi"], ["Peter", "Brändli"], ["Sonja", "Arnold"], ["Heinz", "Dubach"],
] as const;

interface Funktion {
  m: string;
  f: string;
  d: string;
  fuehrung?: boolean;
  abteilung: string;
  aufgaben: string[];
}

const FUNKTIONEN: Record<Branche, Funktion[]> = {
  treuhand: [
    { m: "Sachbearbeiter Buchhaltung", f: "Sachbearbeiterin Buchhaltung", d: "Fachperson Buchhaltung", abteilung: "Buchhaltung",
      aufgaben: ["Führen der Finanzbuchhaltung für KMU-Mandate", "Erstellen von Quartals- und Jahresabschlüssen", "Abwicklung des Zahlungsverkehrs", "Vorbereiten der Mehrwertsteuerabrechnungen"] },
    { m: "Treuhänder mit eidg. Fachausweis", f: "Treuhänderin mit eidg. Fachausweis", d: "Fachperson Treuhand mit eidg. Fachausweis", abteilung: "Treuhand",
      aufgaben: ["Selbständige Betreuung eines eigenen Mandatsportfolios", "Erstellen von Jahresabschlüssen nach OR", "Beratung der Kundschaft in Rechnungslegungsfragen", "Ausfüllen von Steuererklärungen für juristische Personen"] },
    { m: "Mandatsleiter", f: "Mandatsleiterin", d: "Mandatsleitung", fuehrung: true, abteilung: "Treuhand",
      aufgaben: ["Führung eines Teams von vier Mitarbeitenden", "Verantwortung für rund 60 KMU-Mandate", "Akquisition und Betreuung von Neukundinnen und Neukunden", "Qualitätssicherung der Abschlüsse im Team"] },
    { m: "Steuerberater", f: "Steuerberaterin", d: "Fachperson Steuern", abteilung: "Steuern",
      aufgaben: ["Erstellen von Steuererklärungen für Privatpersonen und Unternehmen", "Prüfen von Steuerveranlagungen", "Beratung bei Nachfolgeregelungen", "Korrespondenz mit den Steuerbehörden"] },
    { m: "Kaufmännischer Angestellter", f: "Kaufmännische Angestellte", d: "Kaufmännische Fachperson", abteilung: "Sekretariat",
      aufgaben: ["Empfang und Telefondienst", "Führen der Mandatsablage", "Vorbereiten von Sitzungen", "Erfassen von Belegen"] },
  ],
  revision: [
    { m: "Revisor", f: "Revisorin", d: "Fachperson Revision", abteilung: "Revision",
      aufgaben: ["Durchführen eingeschränkter Revisionen", "Prüfen von Jahresrechnungen", "Erstellen von Revisionsberichten", "Dokumentation der Prüfhandlungen"] },
    { m: "Revisionsassistent", f: "Revisionsassistentin", d: "Revisionsassistenz", abteilung: "Revision",
      aufgaben: ["Mitarbeit bei Abschlussprüfungen", "Vorbereiten von Prüfunterlagen", "Abstimmen von Konten", "Pflege der Arbeitspapiere"] },
    { m: "Leiter Revisionsteam", f: "Leiterin Revisionsteam", d: "Leitung Revisionsteam", fuehrung: true, abteilung: "Revision",
      aufgaben: ["Leitung eines Prüfteams mit fünf Personen", "Planung und Steuerung der Revisionsmandate", "Schlussbesprechungen mit der Kundschaft", "Ausbildung der Revisionsassistenz"] },
  ],
  lohn: [
    { m: "Lohnbuchhalter", f: "Lohnbuchhalterin", d: "Fachperson Lohnbuchhaltung", abteilung: "Lohnbüro",
      aufgaben: ["Monatliche Lohnverarbeitung für rund 30 Mandate", "Abrechnung mit AHV, BVG und Unfallversicherung", "Erstellen der Lohnausweise", "Auskünfte an Mitarbeitende der Kundschaft"] },
    { m: "Sachbearbeiter Personaladministration", f: "Sachbearbeiterin Personaladministration", d: "Fachperson Personaladministration", abteilung: "Lohnbüro",
      aufgaben: ["Erstellen von Arbeitsverträgen", "Führen der Personaldossiers", "Bearbeiten von Absenzen", "Mitarbeit bei Quellensteuerabrechnungen"] },
    { m: "Teamleiter Lohnbüro", f: "Teamleiterin Lohnbüro", d: "Teamleitung Lohnbüro", fuehrung: true, abteilung: "Lohnbüro",
      aufgaben: ["Führung des Lohnteams", "Einführung einer neuen Lohnsoftware", "Fachliche Anlaufstelle für komplexe Fälle", "Budget und Ressourcenplanung"] },
  ],
  immobilien: [
    { m: "Immobilienbewirtschafter", f: "Immobilienbewirtschafterin", d: "Fachperson Immobilienbewirtschaftung", abteilung: "Bewirtschaftung",
      aufgaben: ["Bewirtschaftung eines Portfolios von rund 400 Wohnungen", "Durchführen von Wohnungsabnahmen", "Erstellen der Nebenkostenabrechnungen", "Kontakt mit Mietenden und Handwerksbetrieben"] },
    { m: "Sachbearbeiter Immobilien", f: "Sachbearbeiterin Immobilien", d: "Fachperson Immobilien", abteilung: "Bewirtschaftung",
      aufgaben: ["Erstellen von Mietverträgen", "Mahnwesen", "Bearbeiten von Schadenmeldungen", "Pflege der Liegenschaftsdaten"] },
    { m: "Leiter Bewirtschaftung", f: "Leiterin Bewirtschaftung", d: "Leitung Bewirtschaftung", fuehrung: true, abteilung: "Bewirtschaftung",
      aufgaben: ["Führung von drei Bewirtschaftenden", "Verantwortung für die Eigentümerberichte", "Vergabe grösserer Unterhaltsarbeiten", "Verhandlungen mit Eigentümerschaften"] },
  ],
  logistik: [
    { m: "Disponent", f: "Disponentin", d: "Fachperson Disposition", abteilung: "Disposition",
      aufgaben: ["Tourenplanung für die Region Mittelland", "Einsatzplanung der Fahrerinnen und Fahrer", "Überwachung der Liefertermine", "Bearbeiten von Reklamationen"] },
    { m: "Logistiker EFZ", f: "Logistikerin EFZ", d: "Logistikfachperson EFZ", abteilung: "Lager",
      aufgaben: ["Warenannahme und Eingangskontrolle", "Kommissionieren von Aufträgen", "Bedienen von Staplern", "Inventur"] },
    { m: "Leiter Lager", f: "Leiterin Lager", d: "Leitung Lager", fuehrung: true, abteilung: "Lager",
      aufgaben: ["Führung von zwölf Mitarbeitenden im Lager", "Planung der Schichten", "Einhaltung der Arbeitssicherheit", "Optimierung der Lagerabläufe"] },
    { m: "Sachbearbeiter Zoll", f: "Sachbearbeiterin Zoll", d: "Fachperson Zoll", abteilung: "Zoll",
      aufgaben: ["Erstellen von Zolldokumenten", "Klärungen mit dem Bundesamt für Zoll und Grenzsicherheit", "Prüfen von Ursprungsnachweisen", "Ablage der Ausfuhrbelege"] },
  ],
};

const FREITEXTE = [
  "Besonders hervorzuheben ist die Mitarbeit bei der Umstellung auf die neue Buchhaltungssoftware.",
  "Im letzten Jahr wurde zusätzlich die Ausbildung einer lernenden Person begleitet.",
  "Die Zusammenarbeit mit der Kundschaft war stets von Vertrauen geprägt.",
  "Auch in der Zeit mit hoher Arbeitslast blieben die Ergebnisse verlässlich.",
];

// ============================================================================
// Modell der Mitarbeitenden und Zeugnisse
// ============================================================================

type Status = "draft" | "pending_manager" | "manager_submitted" | "final" | "revoked";
type Note = "ungenuegend" | "genuegend" | "gut" | "sehr_gut";
const NOTEN: Note[] = ["ungenuegend", "genuegend", "gut", "sehr_gut"];
const RANG: Record<Status, number> = { draft: 0, pending_manager: 1, manager_submitted: 2, final: 3, revoked: 4 };

interface Person {
  n: number;
  id: string;
  firma: Firma;
  gender: "m" | "f" | "d";
  vorname: string;
  nachname: string;
  funktion: Funktion;
  titel: string;
  eintritt: string;
  austritt: string | null;
  geburt: string;
  pensum: number;
  ort: string;
  niveau: number; // 0..3, Mittelwert der Noten
  zeugnisse: Zeugnis[];
  alter: number;
  loeschen?: boolean;
}

interface Einladung {
  n: number;
  id: string;
  token: string;
  email: string;
  name: string;
  status: "pending" | "viewed" | "submitted" | "expired";
  erstellt: number;
  gesehen: number | null;
  abgegeben: number | null;
  ablauf: number;
}

interface Freigabe {
  n: number;
  id: string;
  token: string;
  slot: 1 | 2;
  email: string;
  name: string;
  rolle: string;
  status: "pending" | "viewed" | "confirmed" | "declined" | "expired";
  gesendet: number;
  gesehen: number | null;
  bestaetigt: number | null;
  ablauf: number;
  textHash: string | null;
  veraltet?: boolean;
}

interface Zeugnis {
  n: number;
  id: string;
  person: Person;
  status: Status;
  typ: "schluss" | "zwischen" | "arbeitsbestaetigung";
  legacy: string | null;
  austrittsgrund: "wunsch_an" | "wunsch_ag" | "einvernehmen" | "pensionierung" | null;
  wert: "standard" | "wertschaetzender" | "top";
  bedauern: boolean;
  reorg: boolean;
  vgWechsel: boolean;
  internerWechsel: boolean;
  neueFunktion: string | null;
  wechselDatum: string | null;
  signaturModus: "digital" | "handwritten";
  sigOverride: [string, string] | null;
  alter: number; // Tage seit Erstellung
  erstelltVon: Konto;
  selbst: boolean; // Selbstbeurteilung durch HR statt Einladung
  einladungen: Einladung[];
  bewertungen: Evaluation[];
  bewerterEmail: string | null;
  freigaben: Freigabe[];
  text: string | null;
  bearbeitet: string | null;
  bearbeitetVon: Konto | null;
  versiegeltVon: Konto | null;
  widerrufenVon: Konto | null;
  widerrufGrund: string | null;
  archiviert: boolean;
  // Zeitpunkte (Tage vorher)
  tGeneriert: number | null;
  tFinal: number | null;
  tWiderruf: number | null;
  siegel?: { hash: string; canonical: string; meta: CertificateMetaFields; signature: string; keyId: string };
}

/** Zeitpunkt im Ablauf: `offset` Tage nach der Erstellung, gestaucht bei jungen Zeugnissen. */
function schritt(z: Zeugnis, offset: number): number {
  const skala = Math.min(1, z.alter / 10);
  return Math.max(0.02, z.alter - offset * skala);
}

function noteAus(niveau: number): Note {
  const v = Math.max(0, Math.min(3, Math.round(niveau + zwischen(-0.7, 0.7))));
  return NOTEN[v];
}

let zaehlerEinladung = 0;
let zaehlerFreigabe = 0;

function baueDaten(bausteine: PhraseBlock[]) {
  // ---------- Mitarbeitende ----------
  const nachnamen = mische(NACHNAMEN);
  const personen: Person[] = [];
  let pn = 0;
  for (const firma of FIRMEN) {
    // 2 zusätzliche Personen (F1, F4) werden am Ende gelöscht (Prüfregister).
    const anzahl = firma.personen + (firma.key === "F1" || firma.key === "F4" ? 1 : 0);
    for (let i = 0; i < anzahl; i++) {
      pn++;
      const gender: "m" | "f" | "d" = pn % 15 === 7 ? "d" : pn % 2 === 0 ? "f" : "m";
      const funktion = i === 0 ? FUNKTIONEN[firma.branche].find((f) => f.fuehrung) ?? FUNKTIONEN[firma.branche][0]
        : waehle(FUNKTIONEN[firma.branche]);
      const vorname = waehle(VORNAMEN[gender]);
      const nachname = nachnamen[(pn - 1) % nachnamen.length];
      const niveauWahl = rnd();
      const niveau = niveauWahl < 0.35 ? 3 : niveauWahl < 0.75 ? 2.1 : niveauWahl < 0.95 ? 1.2 : 0.5;
      personen.push({
        n: pn, id: uid(T.person, pn), firma, gender, vorname, nachname, funktion,
        titel: funktion[gender], eintritt: "", austritt: null, geburt: "", pensum: waehle([100, 100, 100, 90, 80, 60]),
        ort: firma.ort, niveau, zeugnisse: [], alter: 0,
        loeschen: i === anzahl - 1 && (firma.key === "F1" || firma.key === "F4"),
      });
    }
  }

  // ---------- Zeugnisse: Anzahl und Status ----------
  const statusPool: Status[] = [];
  const muster: Status[] = ["final", "draft", "pending_manager", "manager_submitted", "final", "final", "revoked",
    "pending_manager", "manager_submitted", "final", "draft", "final", "manager_submitted", "pending_manager"];
  for (let i = 0; i < 5; i++) statusPool.push(...muster);
  const status = mische(statusPool); // 70: 25 final, 10 draft, 15 pending, 15 submitted, 5 revoked

  const zeugnisse: Zeugnis[] = [];
  let zn = 0;
  let si = 0;
  const typFolge = ["schluss", "zwischen", "schluss", "arbeitsbestaetigung", "zwischen"] as const;
  let typIndex = 0;

  for (const firma of FIRMEN) {
    const leute = personen.filter((p) => p.firma === firma && !p.loeschen);
    const doppelt = firma.zeugnisse - leute.length; // so viele Personen bekommen zwei Zeugnisse
    leute.forEach((p, i) => {
      const zwei = i < doppelt;
      const st = zwei ? [status[si++], status[si++]] : [status[si++]];
      // Das ältere Zeugnis bekommt den weiter fortgeschrittenen Status.
      st.sort((a, b) => RANG[b] - RANG[a]);
      const typen: ("schluss" | "zwischen" | "arbeitsbestaetigung")[] = zwei
        ? ["zwischen", i % 3 === 2 ? "arbeitsbestaetigung" : "schluss"]
        : [typFolge[typIndex++ % typFolge.length]];
      st.forEach((s, k) => zeugnisse.push(neuesZeugnis(++zn, p, s, typen[k])));
    });
  }
  // Die beiden Personen zum Löschen: je ein versiegeltes (bzw. widerrufenes) Zeugnis.
  for (const p of personen.filter((x) => x.loeschen)) {
    zeugnisse.push(neuesZeugnis(++zn, p, p.firma.key === "F1" ? "final" : "revoked", "schluss"));
  }

  // ---------- Alter, Typ-Details, Kalenderdaten ----------
  const typZaehler = { legacy: 0 };
  for (const z of zeugnisse) {
    const p = z.person;
    const k = z.n;
    switch (z.status) {
      case "final":
      case "revoked":
        z.alter = zwischen(9, SPANNE_TAGE);
        break;
      case "manager_submitted":
        z.alter = zwischen(5, 80);
        break;
      case "pending_manager":
        z.alter = k % 3 === 0 ? zwischen(22, 85) : zwischen(1.5, 12);
        break;
      default:
        z.alter = zwischen(0.2, 60);
    }
    if (z.typ === "zwischen") {
      if (k % 5 === 1) z.vgWechsel = true;
      else if (k % 5 === 3) {
        z.internerWechsel = true;
        z.neueFunktion = p.gender === "f" ? "Teamleiterin" : p.gender === "m" ? "Teamleiter" : "Teamleitung";
      }
    }
    if (z.typ === "schluss") {
      z.austrittsgrund = (["wunsch_an", "wunsch_ag", "einvernehmen", "wunsch_an", "pensionierung"] as const)[k % 5];
      z.reorg = z.austrittsgrund === "wunsch_ag" && k % 2 === 0;
      z.bedauern = z.austrittsgrund === "wunsch_an" && (p.firma.vorgabeBedauern || k % 3 === 0);
    }
    z.wert = p.niveau >= 2.9 ? "top" : p.niveau >= 2 ? (k % 2 ? "wertschaetzender" : "standard") : "standard";
    // Altbestand: drei frühe, versiegelte Zeugnisse mit Typen aus der Zeit vor 012.
    if (z.status === "final" && z.alter > 80 && typZaehler.legacy < 3) {
      if (z.typ === "zwischen" && !z.vgWechsel && !z.internerWechsel) {
        z.legacy = "funktionswechsel";
        z.neueFunktion = p.gender === "f" ? "Projektleiterin" : p.gender === "m" ? "Projektleiter" : "Projektleitung";
        typZaehler.legacy++;
      } else if (z.typ === "schluss" && z.austrittsgrund === "wunsch_an") {
        z.legacy = p.gender === "f" ? "wunsch_mitarbeiterin" : "wunsch_mitarbeiter";
        typZaehler.legacy++;
      }
    }
    if (k % 6 === 4) z.signaturModus = "handwritten";
    if (k % 9 === 2 && p.firma.sig2[0]) {
      const fk = FK_NAMEN[k % FK_NAMEN.length];
      z.sigOverride = [`${fk[0]} ${fk[1]}`, "Teamleitung"];
    }
    const bearb = bearbeitende(p.firma);
    z.erstelltVon = bearb[k % bearb.length];
  }
  // Zwei Zeugnisse einer Person: das ältere liegt deutlich vor dem neueren.
  for (const p of personen) {
    const zs = zeugnisse.filter((z) => z.person === p);
    p.zeugnisse = zs;
    if (zs.length === 2 && zs[0].alter < zs[1].alter + 10) {
      zs[0].alter = Math.min(SPANNE_TAGE, zs[1].alter + zwischen(10, 30));
      if (zs[0].alter < zs[1].alter + 2) zs[1].alter = Math.max(0.2, zs[0].alter - 5);
    }
    p.alter = Math.max(...zs.map((z) => z.alter), 1) + zwischen(0.05, 3);
  }

  // Personendaten aus den Zeugnissen ableiten: Austritt, Eintritt, Geburt.
  for (const p of personen) {
    const zs = p.zeugnisse;
    const austrittZ = zs.find((z) => z.typ === "schluss" || (z.typ === "arbeitsbestaetigung" && z.n % 2 === 0));
    if (austrittZ) {
      const fertig = RANG[austrittZ.status] >= RANG.final;
      // Versiegelt: Austritt am letzten Monatsende vor der Ausstellung. Offen: steht bevor.
      p.austritt = fertig
        ? datum((BEZUG_MS - Date.parse(`${monatsanfang(datum(schritt(austrittZ, 7)))}T00:00:00Z`)) / 86_400_000 + 1)
        : monatsende(datum(austrittZ.alter - 45));
    }
    const ende = p.austritt ?? BEZUG;
    const jahre = ganz(1, 14);
    p.eintritt = monatsanfang(jahreZurueck(ende, jahre));
    if (p.eintritt >= ende) p.eintritt = monatsanfang(jahreZurueck(ende, 1));
    const pensioniert = zs.some((z) => z.austrittsgrund === "pensionierung");
    p.geburt = pensioniert
      ? `${Number(ende.slice(0, 4)) - 65}-${String(ganz(1, 12)).padStart(2, "0")}-${String(ganz(1, 28)).padStart(2, "0")}`
      : `${Number(p.eintritt.slice(0, 4)) - ganz(19, 38)}-${String(ganz(1, 12)).padStart(2, "0")}-${String(ganz(1, 28)).padStart(2, "0")}`;
    if (pensioniert) p.eintritt = monatsanfang(jahreZurueck(ende, ganz(12, 25)));
    for (const z of zs) if (z.internerWechsel) z.wechselDatum = monatsanfang(datum(z.alter - 40));
  }

  // ---------- Einladungen und Bewertungen ----------
  const fkMails = FK_NAMEN.map(([v, n]) => [`${v} ${n}`, `fk.${slug(n)}@test.zeugnio.ch`] as const);
  for (const z of zeugnisse) {
    if (z.status === "draft") continue;
    if (z.typ === "arbeitsbestaetigung") continue;
    // Drei Zeugnisse ohne Einladung: HR beurteilt selbst (046).
    if (z.status === "manager_submitted" && z.n % 7 === 0) {
      z.selbst = true;
      z.bewerterEmail = z.erstelltVon.email;
    }
    const [fkName, fkMail] = fkMails[z.person.n % fkMails.length];
    const offen = z.status === "pending_manager";
    if (!z.selbst) {
      const erstellt = schritt(z, 1);
      if (offen) {
        const abgelaufen = z.alter > 15;
        const gesehen = z.n % 2 === 0 ? Math.max(0.01, erstellt - zwischen(0.1, 1)) : null;
        const st = abgelaufen ? (z.n % 4 === 0 ? "expired" : "pending") : gesehen !== null ? "viewed" : "pending";
        z.einladungen.push(neueEinladung(z, fkMail, fkName, st, erstellt, gesehen, null, erstellt - 14));
      } else {
        const gesehen = schritt(z, 2);
        const abgegeben = schritt(z, 4);
        z.einladungen.push(neueEinladung(z, fkMail, fkName, "submitted", erstellt, gesehen, abgegeben, erstellt - 14));
        z.bewerterEmail = fkMail;
        // Zweite Einladung, die nie beantwortet wurde: Beim Versiegeln schliesst
        // finalize/route.ts sie (status expired, expires_at = Zeitpunkt des Versiegelns).
        if ((z.status === "final" || z.status === "revoked") && z.n % 4 === 0) {
          const [n2, m2] = fkMails[(z.person.n + 3) % fkMails.length];
          z.einladungen.push(neueEinladung(z, m2, n2, "expired", schritt(z, 1.5), null, null, schritt(z, 7)));
        }
      }
    }
    if (!offen) {
      // Ziel einseitig (Seitenzahl-Entscheid 20.11.): HR waehlt aus den vorgeschlagenen
      // Kernkompetenzen aus, statt alle zu nehmen. Mit allen 11 plus Zusatz wird fast jedes
      // Zeugnis zweiseitig, und ein Text, der ueber die Seite laeuft, besteht /verify heute
      // nicht (die Fusszeile mit dem Hash landet im extrahierten Text, siehe Bericht).
      const fk = !!z.person.funktion.fuehrung;
      const skills = mische(SKILLS.filter((s) => s.employeeType === "mitarbeiter" && s.core)).slice(0, fk ? 4 : 6);
      const extra = mische(SKILLS.filter((s) => s.employeeType === "mitarbeiter" && !s.core)).slice(0, ganz(0, 1));
      const fuehrung: SkillMeta[] = fk
        ? SKILLS.filter((s) => s.employeeType === "fuehrungskraft" && s.core)
        : [];
      const gewaehlt = [...fuehrung, ...skills, ...extra].sort((a, b) => a.order - b.order);
      const freiBei = z.n % 5 === 0 ? gewaehlt[gewaehlt.length - 1].key : null;
      z.bewertungen = gewaehlt.map((s) => ({
        category: s.key,
        subcategory: s.theme,
        rating: noteAus(z.person.niveau),
        freeText: s.key === freiBei ? FREITEXTE[z.n % FREITEXTE.length] : undefined,
      }));
    }
  }

  // ---------- Text (generateCertificate) ----------
  for (const z of zeugnisse) {
    if (RANG[z.status] < RANG.manager_submitted) continue;
    z.tGeneriert = schritt(z, 5);
    const p = z.person;
    const genDatum = datum(z.tGeneriert);
    const ausstellung = z.typ === "schluss" && p.austritt && p.austritt <= genDatum ? p.austritt : genDatum;
    const employee: EmployeeData = {
      firstName: p.vorname, lastName: p.nachname, gender: p.gender, functionTitle: p.titel,
      entryDate: p.eintritt, exitDate: p.austritt ?? undefined, dateOfBirth: p.geburt,
      employmentPercentage: p.pensum, isManager: !!p.funktion.fuehrung,
    };
    const cert: CertificateData = {
      type: legacyType(z) as CertificateData["type"],
      zeugnisTyp: z.typ,
      austrittsgrund: z.austrittsgrund,
      wertschaetzung: z.wert,
      optinBedauern: z.bedauern,
      optinReorg: z.reorg,
      optinVorgesetztenwechsel: z.vgWechsel,
      optinInternerWechsel: z.internerWechsel,
      tasks: aufgaben(z),
      thankEmployee: z.typ === "schluss",
      location: p.firma.ort,
      date: ausstellung,
      companyName: p.firma.name,
      companyAddress: p.firma.adresse,
      companyDescription: p.firma.beschrieb ?? undefined,
      newFunctionTitle: z.neueFunktion ?? undefined,
      newCompanyName: undefined,
      transitionDate: z.wechselDatum ?? undefined,
    };
    const result = generateCertificate(employee, cert, z.bewertungen, bausteine);
    if (!result.text || result.text.length < 200) {
      fail(`Zeugnis ${z.n}: generateCertificate lieferte keinen brauchbaren Text (${result.warnings.join("; ")})`);
    }
    z.text = result.text;
    // HR hat einzelne Texte nachbearbeitet: Pensum ergänzt (edited_text hat Vorrang).
    if (p.pensum < 100 && z.n % 3 === 0) {
      const teile = result.text.split("\n\n");
      teile.splice(1, 0, `Das Arbeitspensum betrug ${p.pensum} Prozent.`);
      z.bearbeitet = teile.join("\n\n");
      z.bearbeitetVon = z.erstelltVon;
    }
  }
  return { personen, zeugnisse };

  function neuesZeugnis(n: number, p: Person, s: Status, typ: Zeugnis["typ"]): Zeugnis {
    return {
      n, id: uid(T.zeugnis, n), person: p, status: s, typ, legacy: null, austrittsgrund: null,
      wert: "standard", bedauern: false, reorg: false, vgWechsel: false, internerWechsel: false,
      neueFunktion: null, wechselDatum: null, signaturModus: "digital", sigOverride: null, alter: 1,
      erstelltVon: KONTEN[0], selbst: false, einladungen: [], bewertungen: [], bewerterEmail: null,
      freigaben: [], text: null, bearbeitet: null, bearbeitetVon: null, versiegeltVon: null,
      widerrufenVon: null, widerrufGrund: null, archiviert: false, tGeneriert: null, tFinal: null, tWiderruf: null,
    };
  }
}

function neueEinladung(
  z: Zeugnis, email: string, nm: string, status: Einladung["status"],
  erstellt: number, gesehen: number | null, abgegeben: number | null, ablauf: number,
): Einladung {
  const n = ++zaehlerEinladung;
  return { n, id: uid(T.einladung, n), token: linkToken(`einladung:${n}`), email, name: nm, status, erstellt, gesehen, abgegeben, ablauf };
}

function legacyType(z: Zeugnis): string {
  return z.legacy ?? deriveLegacyType(z.typ, {
    optinReorg: z.reorg, optinVorgesetztenwechsel: z.vgWechsel, optinInternerWechsel: z.internerWechsel,
  });
}

function aufgaben(z: Zeugnis): string[] {
  const a = z.person.funktion.aufgaben;
  return z.n % 4 === 0 ? a.slice(0, 2) : a.slice(0, 3);
}

/** Unterzeichnende wie in finalize/route.ts: Zeugnis-Override vor Firmenvorgabe. */
function unterzeichnende(z: Zeugnis) {
  const f = z.person.firma;
  return resolveSignatories(
    { signatory_1_name: null, signatory_1_role: null, signatory_2_name: z.sigOverride?.[0] ?? null, signatory_2_role: z.sigOverride?.[1] ?? null },
    { signatory_1_name: f.sig1[0] || null, signatory_1_role: f.sig1[1] || null, signatory_2_name: f.sig2[0] || null, signatory_2_role: f.sig2[1] || null },
  );
}

// ============================================================================
// Freigaben und Siegel
// ============================================================================

async function freigabenUndSiegel(zeugnisse: Zeugnis[]) {
  let fs = 0;
  for (const z of zeugnisse) {
    if (!z.text) continue;
    const body = z.bearbeitet || z.text;
    const sig = unterzeichnende(z);
    const textHash = await certificateTextHash({ edited_text: z.bearbeitet, generated_text: z.text });
    const slots: { slot: 1 | 2; name: string; rolle: string }[] = [];
    if (sig.signatory_1_name) slots.push({ slot: 1, name: sig.signatory_1_name, rolle: sig.signatory_1_role ?? "" });
    if (sig.signatory_2_name) slots.push({ slot: 2, name: sig.signatory_2_name, rolle: sig.signatory_2_role ?? "" });
    // Unterzeichnende mit Konto bekommen die Freigabe an ihre Kontoadresse.
    const mail = (nm: string) => KONTEN.find((k) => name(k) === nm)?.email ?? `${slug(nm)}@test.zeugnio.ch`;
    const gesendet = schritt(z, 5.5);
    const neu = (slot: 1 | 2, nm: string, rolle: string, status: Freigabe["status"], hash: string | null): Freigabe => {
      const n = ++zaehlerFreigabe;
      const gesehen = status === "pending" || (status === "expired" && n % 2) ? null : Math.max(0.01, gesendet - 0.3);
      return {
        n, id: uid(T.freigabe, n), token: linkToken(`freigabe:${n}`), slot, email: mail(nm), name: nm, rolle,
        status, gesendet, gesehen, bestaetigt: status === "confirmed" || status === "declined" ? schritt(z, 6) : null,
        ablauf: gesendet - 14, textHash: hash,
      };
    };

    if (z.status === "final" || z.status === "revoked") {
      if (z.signaturModus === "digital") {
        for (const s of slots) {
          if (s.slot === 2 && z.n % 2 === 0) continue; // nicht jede Firma holt beide Freigaben ein
          z.freigaben.push(neu(s.slot, s.name, s.rolle, "confirmed", textHash));
        }
      }
    } else if (z.status === "manager_submitted" && slots.length) {
      const fall = fs++ % 6;
      const s = slots[0];
      if (fall === 1) z.freigaben.push(neu(1, s.name, s.rolle, "pending", null));
      if (fall === 2) z.freigaben.push(neu(1, s.name, s.rolle, "viewed", null));
      if (fall === 3) z.freigaben.push(neu(1, s.name, s.rolle, "declined", null));
      if (fall === 4) z.freigaben.push(neu(1, s.name, s.rolle, "expired", null));
      if (fall === 5) {
        // Bestätigt für den generierten Text, danach hat HR den Text geändert:
        // Die Freigabe ist veraltet (signoff-binding «stale_text»).
        const alt = await certificateTextHash({ generated_text: z.text });
        const f = neu(1, s.name, s.rolle, "confirmed", alt);
        f.veraltet = true;
        z.freigaben.push(f);
        if (!z.bearbeitet) {
          z.bearbeitet = `${z.text}\n\nDieser Absatz wurde nach der Freigabe ergänzt (Testdaten).`;
          z.bearbeitetVon = z.erstelltVon;
        }
      }
    }
    // Offene Freigaben müssen noch offen sein: Link vor höchstens 13 Tagen verschickt.
    for (const f of z.freigaben) {
      if (f.status === "pending" || f.status === "viewed") {
        f.gesendet = Math.min(f.gesendet, 6);
        f.gesehen = f.status === "viewed" ? Math.max(0.01, f.gesendet - 0.2) : null;
        f.ablauf = f.gesendet - 14;
      }
      if (f.status === "expired") f.ablauf = Math.max(f.gesendet - 14, 0.5);
    }

    if (z.status !== "final" && z.status !== "revoked") continue;
    // ---------- Siegel wie app/api/certificates/[id]/finalize/route.ts ----------
    const f = z.person.firma;
    const meta: CertificateMetaFields = {
      employer: f.name,
      documentTitle: certificateTypeLabel(legacyType(z)),
      signatory1Name: sig.signatory_1_name ?? "",
      signatory1Role: sig.signatory_1_role ?? "",
      signatory2Name: sig.signatory_2_name ?? "",
      signatory2Role: sig.signatory_2_role ?? "",
    };
    const hash = await hashBodyMetaV3(body, meta);
    const signed = signCertificateHash(hash);
    if (!signed) fail("Signieren fehlgeschlagen: kein gültiger Testschlüssel.");
    z.siegel = { hash, canonical: canonicalizeForHashV3(body), meta, signature: signed.signature, keyId: signed.keyId };
    z.tFinal = schritt(z, 7);
    const sealer = versiegelnde(f);
    z.versiegeltVon = sealer[z.n % sealer.length];
    if (z.status === "revoked") {
      z.tWiderruf = Math.max(0.05, z.tFinal - zwischen(1, Math.max(1.5, z.tFinal - 0.1)));
      z.widerrufenVon = sealer[(z.n + 1) % sealer.length];
      z.widerrufGrund = waehle([
        "Falsches Austrittsdatum, ersetzt durch ein neues Zeugnis (Testdaten).",
        "Auf Wunsch der Mitarbeiterin bzw. des Mitarbeiters neu ausgestellt (Testdaten).",
        "Funktion falsch bezeichnet (Testdaten).",
      ]);
    } else if (z.n % 7 === 3) {
      z.archiviert = true;
    }
  }
}

// ============================================================================
// SQL schreiben
// ============================================================================

function schreibeSql(personen: Person[], zeugnisse: Zeugnis[]): string {
  const keyId = activeKeyId();
  sql.length = 0;
  sql.push(
    "-- ============================================================================",
    "-- zeugnio: künstliche Testdaten für die lokale Testdatenbank zeugnio_test",
    "-- Erzeugt von scripts/seed-testdaten.ts. NICHT von Hand ändern, neu erzeugen.",
    `-- Startwert ${STARTWERT}, Bezugsdatum der Zeugnistexte ${BEZUG}, Signaturschlüssel ${keyId}.`,
    "-- Zeitstempel relativ zu now(): die Datei ist bei jedem Lauf gleich, die Daten",
    "-- trotzdem frisch. Ausschliesslich erfundene Personen, Firmen und Adressen.",
    "-- Einspielen: psql -v ON_ERROR_STOP=1 --single-transaction als nmd_zeugnio.",
    "-- Ohne request.jwt.claims: Siegel-Wächter und Firmen-Zuordnung lassen durch.",
    "-- ============================================================================",
    "",
    "set local role nmd_zeugnio_rw;",
    "do $$",
    "begin",
    `  if current_database() <> ${q(DB_NAME)} or inet_server_port() <> ${PORT} then`,
    `    raise exception 'seed.sql läuft nur auf ${DB_NAME} (Port ${PORT}), nicht auf % (Port %)', current_database(), inet_server_port();`,
    "  end if;",
    "  if coalesce(current_setting('request.jwt.claims', true), '') <> '' then",
    "    raise exception 'request.jwt.claims ist gesetzt. Die Testdaten laufen als Eigentümerin ohne Ansprüche.';",
    "  end if;",
    "  if exists (select 1 from auth.users) or exists (select 1 from public.organizations)",
    "     or exists (select 1 from public.companies) or exists (select 1 from public.certificates) then",
    "    raise exception 'Die Datenbank enthält schon Daten. Frisch aufbauen: node scripts/testdb.mjs neu';",
    "  end if;",
    "end",
    "$$;",
  );

  // 1. auth.users (der Trigger legt die Profile an), dann Profile ergänzen
  abschnitt("1. Konten: auth.users (Trigger handle_new_user legt public.profiles an)");
  insert("auth.users", ["id", "email", "created_at", "updated_at", "email_confirmed_at", "last_sign_in_at"],
    KONTEN.map((k) => [q(uid(T.user, k.n)), q(k.email), qt(k.alter), qt(k.alter), qt(k.alter),
      qt(k.sitzung === "aktiv" ? 0.5 + k.n * 0.3 : k.sitzung === "abgelaufen" ? 20 + k.n : k.alter - 0.01)]));
  sql.push("alter table public.profiles disable trigger set_profiles_updated_at;");
  sql.push("update public.profiles p set full_name = v.full_name, created_at = v.t, updated_at = v.t");
  sql.push("from (values");
  sql.push(KONTEN.map((k) => `  (${q(uid(T.user, k.n))}::uuid, ${q(name(k))}, ${zeit(k.alter)})`).join(",\n"));
  sql.push(") v(id, full_name, t) where p.id = v.id;");
  sql.push("alter table public.profiles enable trigger set_profiles_updated_at;");

  // 2. Organisationen und Mitgliedschaften (Admin zuerst)
  abschnitt("2. Organisationen und Mitgliedschaften (Admin zuerst)");
  insert("public.organizations", ["id", "name", "invite_domain_only", "created_by_user_id", "created_at", "updated_at"],
    ORGS.map((o) => {
      const admin = KONTEN.find((k) => k.org === o.key && k.orgRolle === "admin")!;
      return [q(uid(T.org, o.n)), q(o.name), q(o.inviteDomainOnly), q(uid(T.user, admin.n)), qt(o.alter), qt(o.alter)];
    }));
  const mitglieder = [...KONTEN].sort((a, b) => (a.orgRolle === "admin" ? 0 : 1) - (b.orgRolle === "admin" ? 0 : 1) || a.n - b.n);
  insert("public.organization_members", ["organization_id", "user_id", "role", "added_at", "deactivated_at"],
    mitglieder.map((k) => [q(uid(T.org, orgOf(k.org).n)), q(uid(T.user, k.n)), q(k.orgRolle), qt(k.alter - 0.01), qt(k.deaktiviertVor ?? null)]));

  // 3. Firmen
  abschnitt("3. Firmen (organization_id gesetzt: der Zuordnungs-Trigger lässt sie stehen)");
  insert("public.companies", [
    "id", "organization_id", "name", "address", "postal_code", "city", "phone", "email", "website",
    "signatory_1_name", "signatory_1_role", "signatory_2_name", "signatory_2_role", "certificate_footer",
    "company_description", "brand_accent", "default_certificate_font_family", "show_verification_block",
    "default_zeugnis_typ", "default_wertschaetzungsgrad", "default_optin_bedauern", "created_by_user_id",
    "created_at", "updated_at",
  ], FIRMEN.map((f) => {
    const admin = KONTEN.find((k) => k.org === f.org && k.orgRolle === "admin")!;
    return [
      q(uid(T.firma, f.n)), q(uid(T.org, orgOf(f.org).n)), q(f.name), q(f.adresse), q(f.plz), q(f.ort), q(f.telefon),
      q(f.email), q(f.website), q(f.sig1[0] || null), q(f.sig1[1] || null), q(f.sig2[0] || null), q(f.sig2[1] || null),
      q(f.fusszeile), q(f.beschrieb), q(f.akzent), q(f.schrift), q(f.echtheitsblock),
      f.vorgabeTyp ? `${q(f.vorgabeTyp)}::zeugnis_typ` : "null",
      f.vorgabeWert ? `${q(f.vorgabeWert)}::wertschaetzungsgrad` : "null",
      q(f.vorgabeBedauern), q(uid(T.user, admin.n)), qt(f.alter), qt(f.alter),
    ];
  }));

  // 4. Firmenzugänge und Domains
  abschnitt("4. Firmenzugänge (Rolle und Feinrechte) und Domains");
  const zugaenge: string[][] = [];
  for (const k of KONTEN) {
    for (const z of k.firmen) {
      zugaenge.push([q(uid(T.firma, firmaOf(z.firma).n)), q(uid(T.user, k.n)), q(z.zugang),
        q(z.seal ?? null), q(!!z.team), q(!!z.firmendaten), qt(k.alter - 0.02)]);
    }
  }
  insert("public.company_members", ["company_id", "user_id", "access_role", "seal_override", "may_manage_team", "may_edit_company", "added_at"], zugaenge);
  insert("public.company_domains", ["id", "company_id", "domain", "method", "status", "dns_token", "verified_at", "verified_by", "created_at", "updated_at"],
    FIRMEN.filter((f) => f.domain).map((f) => {
      const d = f.domain!;
      const admin = KONTEN.find((k) => k.org === f.org && k.orgRolle === "admin")!;
      const ok = d.status === "verified" || d.status === "email_confirmed";
      return [q(uid(T.domain, f.n)), q(uid(T.firma, f.n)), q(d.domain), q(d.method), q(d.status),
        q(d.method === "dns" ? `zeugnio-verify=${hex(`dns:${f.n}`).slice(0, 32)}` : null),
        qt(ok ? f.alter - 2 : null), q(ok ? uid(T.user, admin.n) : null), qt(f.alter - 1), qt(ok ? f.alter - 2 : f.alter - 1)];
    }));

  // 5. Mitarbeitende
  abschnitt(`5. Mitarbeitende (${personen.length}, davon ${personen.filter((p) => p.loeschen).length} werden in Abschnitt 12 gelöscht)`);
  insert("public.employees", ["id", "company_id", "first_name", "last_name", "gender", "function_title", "department",
    "entry_date", "exit_date", "employment_percentage", "work_location", "is_manager", "date_of_birth", "created_at", "updated_at"],
    personen.map((p) => [q(p.id), q(uid(T.firma, p.firma.n)), q(p.vorname), q(p.nachname), `${q(p.gender)}::gender_type`,
      q(p.titel), q(p.funktion.abteilung), q(p.eintritt), q(p.austritt), q(p.pensum), q(p.ort), q(!!p.funktion.fuehrung),
      q(p.geburt), qt(p.alter), qt(p.alter)]));

  // 6. Zeugnisse als Entwurf
  abschnitt("6. Zeugnisse, alle zuerst als Entwurf");
  insert("public.certificates", ["id", "company_id", "employee_id", "type", "zeugnis_typ", "austrittsgrund",
    "optin_bedauern", "optin_reorg", "optin_vorgesetztenwechsel", "optin_interner_wechsel", "wertschaetzungsgrad",
    "tasks", "status", "thank_employee", "new_function_title", "new_company_name", "transition_date",
    "signatory_2_name", "signatory_2_role", "signature_mode", "created_by_user_id", "created_at", "updated_at"],
    zeugnisse.map((z) => [q(z.id), q(uid(T.firma, z.person.firma.n)), q(z.person.id), `${q(legacyType(z))}::certificate_type`,
      `${q(z.typ)}::zeugnis_typ`, z.austrittsgrund ? `${q(z.austrittsgrund)}::austrittsgrund` : "null",
      q(z.bedauern), q(z.reorg), q(z.vgWechsel), q(z.internerWechsel), `${q(z.wert)}::wertschaetzungsgrad`,
      qa(aufgaben(z)), "'draft'", q(z.typ === "schluss"), q(z.neueFunktion), "null", q(z.wechselDatum),
      q(z.sigOverride?.[0] ?? null), q(z.sigOverride?.[1] ?? null), q(z.signaturModus), q(uid(T.user, z.erstelltVon.n)),
      qt(z.alter), qt(z.alter)]));

  // 7. Einladungen, Bewertungen
  abschnitt("7a. Einladungen an Vorgesetzte (offen, angesehen, abgegeben, abgelaufen); Token in testkonten.txt");
  const einl = zeugnisse.flatMap((z) => z.einladungen.map((e) => ({ z, e })));
  insert("public.manager_invitations", ["id", "certificate_id", "manager_email", "manager_name", "status", "expires_at",
    "viewed_at", "submitted_at", "created_at", "token_hash"],
    einl.map(({ z, e }) => [q(e.id), q(z.id), q(e.email), q(e.name), q(e.status), qt(e.ablauf), qt(e.gesehen), qt(e.abgegeben),
      qt(e.erstellt), q(hashLinkToken(e.token))]));

  abschnitt("7b. Bewertungen (Kategorien aus lib/phrases/skills.ts)");
  let bn = 0;
  const bew: string[][] = [];
  for (const z of zeugnisse) {
    if (!z.bewertungen.length) continue;
    const inv = z.einladungen.find((e) => e.status === "submitted");
    const t = inv?.abgegeben ?? schritt(z, 4);
    for (const b of z.bewertungen) {
      bn++;
      bew.push([q(uid(T.bewertung, bn)), q(z.id), q(inv?.id ?? null), q(z.bewerterEmail), q(b.category), q(b.subcategory ?? null),
        `${q(b.rating)}::rating_value`, q(b.freeText ?? null), qt(t)]);
    }
  }
  insert("public.evaluations", ["id", "certificate_id", "invitation_id", "submitted_by_email", "category", "subcategory", "rating", "free_text", "created_at"], bew);

  abschnitt("7c. Status: Entwurf → wartet auf Vorgesetzte (alle mit Einladung)");
  const mitEinladung = zeugnisse.filter((z) => z.einladungen.length > 0);
  sql.push(`update public.certificates set status = 'pending_manager' where id in (\n  ${mitEinladung.map((z) => q(z.id)).join(",\n  ")}\n);`);

  abschnitt("7d. Text aus generateCertificate(); Status → Vorgesetzte haben abgegeben");
  for (const z of zeugnisse.filter((x) => x.text)) {
    sql.push(`update public.certificates set status = 'manager_submitted', generated_text = ${q(z.text)}` +
      (z.bearbeitet ? `,\n  edited_text = ${q(z.bearbeitet)}, text_last_edited_at = ${zeit(schritt(z, 5.2))}, text_last_edited_by_user_id = ${q(uid(T.user, z.bearbeitetVon!.n))}` : "") +
      `\nwhere id = ${q(z.id)};`);
  }

  abschnitt("7e. Freigaben der Unterzeichnenden (bestätigt, abgelehnt, offen, angesehen, abgelaufen, veraltet)");
  const frei = zeugnisse.flatMap((z) => z.freigaben.map((f) => ({ z, f })));
  insert("public.certificate_signoffs", ["id", "certificate_id", "slot", "email", "name", "role", "status", "sent_at", "viewed_at",
    "confirmed_at", "confirmed_ip", "confirmed_user_agent", "expires_at", "created_by_user_id", "created_at", "updated_at",
    "token_hash", "confirmed_text_hash", "confirmed_name", "confirmed_role"],
    frei.map(({ z, f }) => {
      const best = f.status === "confirmed";
      const abgeschlossen = best || f.status === "declined";
      return [q(f.id), q(z.id), q(f.slot), q(f.email), q(f.name), q(f.rolle || null), q(f.status), qt(f.gesendet), qt(f.gesehen),
        qt(f.bestaetigt), q(abgeschlossen ? `192.0.2.${10 + (f.n % 200)}` : null), q(abgeschlossen ? "Mozilla/5.0 (Testdaten)" : null),
        qt(f.ablauf), q(uid(T.user, z.erstelltVon.n)), qt(f.gesendet), qt(f.bestaetigt ?? f.gesehen ?? f.gesendet),
        q(hashLinkToken(f.token)), q(best ? f.textHash : null), q(best ? f.name : null), q(best ? f.rolle || null : null)];
    }));

  // 8. Versiegeln, widerrufen, archivieren
  abschnitt("8a. Versiegeln wie finalize/route.ts: Hash v3, meta_snapshot, Ed25519-Signatur (Testschlüssel)");
  for (const z of zeugnisse.filter((x) => x.siegel)) {
    const s = z.siegel!;
    sql.push(`update public.certificates set status = 'final', hash = ${q(s.hash)}, hash_version = ${CURRENT_HASH_VERSION},\n` +
      `  canonical_content = ${q(s.canonical)},\n  meta_snapshot = ${qj(s.meta)},\n` +
      `  signature = ${q(s.signature)}, signing_key_id = ${q(s.keyId)}, finalized_at = ${zeit(z.tFinal!)}\nwhere id = ${q(z.id)};`);
  }
  abschnitt("8b. Widerruf");
  for (const z of zeugnisse.filter((x) => x.status === "revoked")) {
    sql.push(`update public.certificates set status = 'revoked', revoked_at = ${zeit(z.tWiderruf!)}, ` +
      `revoked_by_user_id = ${q(uid(T.user, z.widerrufenVon!.n))}, revocation_reason = ${q(z.widerrufGrund)}\nwhere id = ${q(z.id)};`);
  }
  abschnitt("8c. Archiviert");
  const arch = zeugnisse.filter((z) => z.archiviert);
  for (const z of arch) sql.push(`update public.certificates set archived_at = ${zeit(Math.max(0.01, z.tFinal! - 3))} where id = ${q(z.id)};`);

  // 9. audit_log: Zeitpunkte, handelnde Person, feste IDs
  abschnitt("9. audit_log (vom Trigger angelegt): feste IDs, Zeitpunkte und handelnde Person nachtragen");
  const audit: string[] = [];
  let an = 0;
  for (const z of zeugnisse) {
    const add = (st: Status, t: number, actor: Konto | null) =>
      audit.push(`  (${q(z.id)}::uuid, ${q(st)}, ${q(uid(T.audit, ++an))}::uuid, ${zeit(t)}, ${q(actor ? uid(T.user, actor.n) : null)}::uuid)`);
    if (z.einladungen.length) add("pending_manager", z.einladungen[0].erstellt, z.erstelltVon);
    // Abgabe der Vorgesetzten läuft ohne Konto (service_role), Selbstbeurteilung und
    // Arbeitsbestätigung mit der HR-Person.
    if (z.text) add("manager_submitted", z.tGeneriert!, z.einladungen.length ? null : z.erstelltVon);
    if (z.siegel) add("final", z.tFinal!, z.versiegeltVon);
    if (z.status === "revoked") add("revoked", z.tWiderruf!, z.widerrufenVon);
  }
  sql.push("update public.audit_log a set id = v.id, created_at = v.t, actor_user_id = v.actor");
  sql.push("from (values");
  sql.push(audit.join(",\n"));
  sql.push(") v(certificate_id, new_status, id, t, actor)");
  sql.push("where a.certificate_id = v.certificate_id and a.new_status::text = v.new_status;");

  // 10. updated_at der Zeugnisse (der Trigger hätte überall now() gesetzt)
  abschnitt("10. updated_at der Zeugnisse auf den letzten Schritt setzen");
  sql.push("alter table public.certificates disable trigger set_certificates_updated_at;");
  sql.push("update public.certificates c set updated_at = v.t from (values");
  sql.push(zeugnisse.map((z) => {
    const t = Math.min(z.alter, ...[z.tWiderruf, z.tFinal, z.tGeneriert, ...z.einladungen.map((e) => e.abgegeben ?? e.erstellt)]
      .filter((x): x is number => typeof x === "number"));
    return `  (${q(z.id)}::uuid, ${zeit(t)})`;
  }).join(",\n"));
  sql.push(") v(id, t) where c.id = v.id;");
  sql.push("alter table public.certificates enable trigger set_certificates_updated_at;");

  // 11. Arbeitgeber-Badge
  abschnitt("11. Arbeitgeber-Badge (Firmen mit bestätigter Domain und versiegeltem Zeugnis)");
  const badge = FIRMEN.filter((f) => (f.domain?.status === "verified" || f.domain?.status === "email_confirmed")
    && zeugnisse.some((z) => z.person.firma === f && z.siegel));
  if (badge.length) {
    sql.push("alter table public.companies disable trigger set_companies_updated_at;");
    sql.push(`update public.companies set has_employer_badge = true where id in (${badge.map((f) => q(uid(T.firma, f.n))).join(", ")});`);
    sql.push("alter table public.companies enable trigger set_companies_updated_at;");
    insert("public.employer_badges", ["id", "company_id", "badge_type", "issued_at", "active"],
      badge.map((f) => {
        const erstes = Math.max(...zeugnisse.filter((z) => z.person.firma === f && z.tFinal).map((z) => z.tFinal!));
        return [q(uid(T.badge, f.n)), q(uid(T.firma, f.n)), q("verified_certificate_employer"), qt(erstes), "true"];
      }));
  }

  // 12. Echtheitsprüfungen (vor dem Löschen, damit sie auch gelöschte Zeugnisse treffen)
  abschnitt("12a. Echtheitsprüfungen (echt, widerrufen, verändert, unbekannt), ohne Text und ohne Adresse");
  const pruef: string[][] = [];
  let vn = 0;
  for (const z of zeugnisse.filter((x) => x.siegel)) {
    const anzahl = z.n % 3 === 0 ? 2 : z.n % 3 === 1 ? 1 : 0;
    for (let i = 0; i < anzahl; i++) {
      vn++;
      const t = zwischen(0.05, Math.max(0.1, z.tFinal! - 0.05));
      const res = z.status === "revoked" && (z.tWiderruf ?? 0) > t ? "revoked" : "verified";
      pruef.push([q(uid(T.pruefung, vn)), q("inline-text"), q(z.siegel!.hash), q(z.id), `${q(res)}::verify_result`, "false", qt(t)]);
    }
  }
  // Kopf oder Unterschriften getauscht (Body echt, Siegel-Hash anders) und unbekannte Dokumente.
  for (const z of zeugnisse.filter((x) => x.siegel).slice(0, 3)) {
    vn++;
    pruef.push([q(uid(T.pruefung, vn)), q("inline-text"), q(hex(`mismatch:${z.n}`)), q(z.id), "'mismatch'::verify_result", "false",
      qt(zwischen(0.1, z.tFinal!))]);
  }
  for (let i = 0; i < 8; i++) {
    vn++;
    pruef.push([q(uid(T.pruefung, vn)), q("inline-text"), q(hex(`unbekannt:${i}`)), "null", "'unknown'::verify_result", "false",
      qt(zwischen(0.1, SPANNE_TAGE))]);
  }
  insert("public.verifications", ["id", "uploaded_file_path", "calculated_hash", "matched_certificate_id", "result", "paid", "created_at"], pruef);

  // 12b. Löschen: zwei Personen samt versiegeltem Zeugnis → Prüfregister
  const weg = personen.filter((p) => p.loeschen);
  abschnitt("12b. Löschen wie zeugnio_delete_employee (036): Zeugnisse ins Prüfregister, Protokoll ohne Personendaten");
  sql.push("set local zeugnio.loeschen = 'on';");
  sql.push(`delete from public.certificates where employee_id in (${weg.map((p) => q(p.id)).join(", ")});`);
  sql.push(`delete from public.employees where id in (${weg.map((p) => q(p.id)).join(", ")});`);
  sql.push("set local zeugnio.loeschen = '';");
  const loeschTage = [9, 33];
  weg.forEach((p, i) => {
    const z = zeugnisse.find((x) => x.person === p)!;
    sql.push(`update public.certificate_register set registered_at = ${zeit(loeschTage[i])} where certificate_id = ${q(z.id)};`);
  });
  insert("public.deletion_log", ["deleted_at", "actor_user_id", "scope", "organization_id", "company_id", "company_name",
    "employees_deleted", "certificates_deleted", "certificates_registered"], [
    ...weg.map((p, i) => {
      const sealer = versiegelnde(p.firma)[0];
      return [qt(loeschTage[i]), q(uid(T.user, sealer.n)), "'employee'", q(uid(T.org, orgOf(p.firma.org).n)), q(uid(T.firma, p.firma.n)),
        q(p.firma.name), "1", "1", "1"];
    }),
    [qt(61), "null", "'company'", q(uid(T.org, 2)), q(uid(T.firma, 99)), q("Musterfeld Gastro GmbH (Test, gelöscht)"), "3", "2", "1"],
    [qt(15), q(uid(T.user, 99)), "'account'", "null", "null", "null", "0", "0", "0"],
  ]);

  // 13. AGB, Org-Einladungen, Anmeldung, Rate-Limits
  abschnitt(`13a. AGB-Zustimmungen (aktuell ${TERMS_VERSION}; ein Konto nur ältere Fassung)`);
  let tn = 0;
  insert("public.terms_acceptances", ["id", "user_id", "terms_version", "accepted_at"],
    KONTEN.flatMap((k) => k.agb.map((v) => {
      const t = v === TERMS_VERSION ? Math.min(k.alter, 6) - 0.1 * (k.n % 5) : Math.min(k.alter, 8);
      return [q(uid(T.agb, ++tn)), q(uid(T.user, k.n)), q(v), qt(t)];
    })));

  abschnitt("13b. Einladungen in Organisationen (offen, angenommen, zurückgezogen, abgelaufen)");
  const orgEinl: [number, string, string, "admin" | "mitglied", Zugang | null, string[], number, number, number | null, string | null, number | null][] = [
    // n, org, email, org_role, company_role, firmen, erstellt, ablauf, angenommen, angenommen_von, zurückgezogen
    [1, "O1", "mb.neu@test.zeugnio.ch", "mitglied", "hr", ["F1"], 2, -12, null, null, null],
    [2, "O1", "mb.hr@test.zeugnio.ch", "mitglied", "hr", ["F1", "F3"], 105, 91, 104, "u3", null],
    [3, "O1", "mb.zurueck@test.zeugnio.ch", "mitglied", "lesen", ["F2"], 40, 26, null, null, 38],
    [4, "O2", "ms.zweitadmin@test.zeugnio.ch", "admin", null, [], 30, 16, null, null, null],
    [5, "O3", "mw.neu@test.zeugnio.ch", "mitglied", "hr", ["F6"], 1, -13, null, null, null],
  ];
  insert("public.organization_invitations", ["id", "organization_id", "email", "org_role", "company_role", "company_ids", "token_hash",
    "invited_by_user_id", "created_at", "expires_at", "accepted_at", "accepted_by_user_id", "revoked_at"],
    orgEinl.map(([n, org, mail, rolle, zugang, firmen, erst, ab, ang, von, zur]) => {
      const admin = KONTEN.find((k) => k.org === org && k.orgRolle === "admin")!;
      return [q(uid(T.orgEinladung, n)), q(uid(T.org, orgOf(org).n)), q(mail), q(rolle), q(zugang),
        firmen.length ? `array[${firmen.map((f) => `${q(uid(T.firma, firmaOf(f).n))}::uuid`).join(", ")}]` : "'{}'::uuid[]",
        q(hex(`org-einladung:${n}`)), q(uid(T.user, admin.n)), qt(erst), qt(ab), qt(ang), q(von ? uid(T.user, kontoOf(von).n) : null), qt(zur)];
    }));

  abschnitt("13c. Sitzungen und Anmelde-Anforderungen (nur HMAC-Platzhalter; anmelden geht über testdb.mjs anmelden)");
  let sn = 0;
  const sitz: string[][] = [];
  for (const k of KONTEN.filter((x) => x.sitzung)) {
    const start = k.sitzung === "aktiv" ? 0.5 + k.n * 0.3 : 20 + k.n;
    sn++;
    sitz.push([q(uid(T.sitzung, sn)), q(hex(`sitzung:${sn}`)), q(uid(T.user, k.n)), qt(start), qt(start - 14), qt(Math.max(0.01, start - 0.4))]);
  }
  insert("auth.sessions", ["id", "token_hmac", "user_id", "created_at", "expires_at", "last_seen_at"], sitz);
  // Keine offene Anforderung: eingelöst, abgelaufen, gesperrt (5 Fehlversuche).
  const anm: [number, string, number, number | null, number][] = [
    [1, KONTEN[0].email, 0.6, 0.59, 0],
    [2, KONTEN[1].email, 0.9, 0.88, 1],
    [3, KONTEN[2].email, 0.4, null, 0],
    [4, "unbekannt@test.zeugnio.ch", 0.3, null, 5],
    [5, KONTEN[6].email, 3, 2.99, 0],
  ];
  insert("auth.login_requests", ["id", "email", "link_hmac", "code_hmac", "attempts", "expires_at", "used_at", "created_at"],
    anm.map(([n, mail, erst, used, tries]) => [q(uid(T.anmeldung, n)), q(mail), q(hex(`link:${n}`)), q(hex(`code:${n}`)), q(tries),
      qt(erst - 15 / 1440), qt(used), qt(erst)]));

  abschnitt("13d. Rate-Limit-Zähler (IP-Adressen aus 192.0.2.0/24, keine echten)");
  const rl: [string, number, number, number][] = [
    ["verify:192.0.2.17", 0.2, 3, 1 / 1440],
    ["verify:192.0.2.23", 0.05, 20, 1 / 1440],
    ["auth:anfordern:ip:192.0.2.5", 0.6, 2, 1 / 24],
    ["auth:anfordern:global:stunde", 0.6, 4, 1 / 24],
    ["auth:anfordern:global:tag", 0.6, 9, 1],
    ["auth:einloesen:ip:192.0.2.5", 0.59, 1, 1 / 96],
    ["signoff-submit:192.0.2.40", 2.5, 1, 1 / 24],
    [`invite:${uid(T.user, 2)}`, 1.2, 2, 1 / 24],
    [`team-invite:${uid(T.user, 1)}`, 2, 1, 1 / 24],
    ["verify:192.0.2.99", 3, 5, 1 / 1440],
  ];
  insert("public.rate_limit_counters", ["key", "window_start", "hits", "expires_at"],
    rl.map(([key, t, hits, fenster]) => [q(key), qt(t), q(hits), qt(t - fenster)]));

  abschnitt("Ende");
  sql.push("reset role;");
  return sql.join("\n") + "\n";
}

// ============================================================================
// testkonten.txt
// ============================================================================

function schreibeKonten(zeugnisse: Zeugnis[]): string {
  const z: string[] = [];
  z.push("zeugnio – Testkonten der lokalen Testdatenbank (künstliche Daten)");
  z.push(`Erzeugt von scripts/seed-testdaten.ts, Startwert ${STARTWERT}. App: ${APP_URL}`);
  z.push("");
  z.push("Anmelden: Code holen mit");
  z.push("    node scripts/testdb.mjs anmelden <mail>");
  z.push(`dann auf ${APP_URL}/login die Adresse eingeben und den Code 123456 eintippen.`);
  z.push("");
  for (const o of ORGS) {
    z.push(`== ${o.name}${o.fremd ? "  ← Fremd-Organisation: sieht die anderen nicht" : ""}`);
    z.push(`   Firmen: ${FIRMEN.filter((f) => f.org === o.key).map((f) => f.name).join(" · ")}`);
    for (const k of KONTEN.filter((x) => x.org === o.key)) {
      z.push(`   ${k.email.padEnd(32)} ${name(k)}`);
      const zug = k.orgRolle === "admin" ? "Admin (alle Firmen der Organisation)"
        : k.firmen.map((f) => {
          const fein = [f.seal === true ? "+versiegeln" : f.seal === false ? "−versiegeln" : "", f.team ? "+Team" : "", f.firmendaten ? "+Firmendaten" : ""]
            .filter(Boolean).join(" ");
          return `${firmaOf(f.firma).name}: ${f.zugang}${fein ? ` (${fein})` : ""}`;
        }).join("; ");
      z.push(`      Rolle: ${zug}`);
      z.push(`      ${k.beschreibung}${k.deaktiviertVor ? " [DEAKTIVIERT]" : ""}${k.agb.includes(TERMS_VERSION) ? "" : " [AGB-Zustimmung offen]"}`);
    }
    z.push("");
  }
  z.push("== Offene Links (ohne Anmeldung, 14 Tage gültig ab Versand)");
  for (const zz of zeugnisse) {
    for (const e of zz.einladungen.filter((x) => (x.status === "pending" || x.status === "viewed") && x.ablauf < 0)) {
      z.push(`   Beurteilung ${zz.person.vorname} ${zz.person.nachname} (${zz.person.firma.name}), ${e.email}:`);
      z.push(`      ${APP_URL}/app/invitations/${e.token}`);
    }
  }
  for (const zz of zeugnisse) {
    for (const f of zz.freigaben.filter((x) => (x.status === "pending" || x.status === "viewed") && x.ablauf < 0)) {
      z.push(`   Freigabe Slot ${f.slot} für ${zz.person.vorname} ${zz.person.nachname} (${zz.person.firma.name}), ${f.email}:`);
      z.push(`      ${APP_URL}/app/signoffs/${f.token}`);
    }
  }
  z.push("");
  z.push("Nur künstliche Daten. Keine echten Personen, Firmen oder Adressen eintragen.");
  return z.join("\n") + "\n";
}

// ============================================================================
// --pruefen: versiegelte Zeugnisse nachrechnen wie /api/verify
// ============================================================================

async function extractPdfText(bytes: Buffer): Promise<string> {
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, disableFontFace: true }).promise;
  const parts: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    parts.push((content.items as any[]).map((i) => i.str ?? "").join(" "));
  }
  await doc.destroy();
  return parts.join(" ");
}

async function pruefen(): Promise<void> {
  const certs = queryJson<any[]>(`
    select coalesce(json_agg(x order by x.id), '[]') from (
      select c.*, to_json(e) as employees, to_json(co) as companies,
             (select coalesce(json_agg(s order by s.slot), '[]') from public.certificate_signoffs s
               where s.certificate_id = c.id and s.status = 'confirmed') as signoffs
        from public.certificates c
        join public.employees e on e.id = c.employee_id
        join public.companies co on co.id = c.company_id
       where c.status in ('final', 'revoked')
    ) x;`);
  const register = queryJson<any[]>(
    "select coalesce(json_agg(r order by r.certificate_id), '[]') from public.certificate_register r;");
  if (certs.length === 0) fail("Keine versiegelten Zeugnisse gefunden. Zuerst Daten einspielen.");

  const byHash = new Map<string, any>();
  for (const c of certs) byHash.set(c.hash, c);
  for (const r of register) if (!byHash.has(r.hash)) byHash.set(r.hash, { ...r, id: r.certificate_id, fromRegister: true });

  let ok = 0;
  const fehler: string[] = [];
  const pruefe = (bedingung: boolean, was: string) => {
    if (!bedingung) fehler.push(was);
    return bedingung;
  };
  const renderSealed = OHNE_PDF ? null : (await import("../lib/certificate/render-sealed")).renderSealedCertificate;

  for (const c of certs) {
    const label = `${c.id} (${c.status})`;
    const vorher = fehler.length;
    const body: string = c.edited_text || c.generated_text || "";
    const meta = toMetaFields(c.meta_snapshot);
    pruefe(c.hash_version === CURRENT_HASH_VERSION, `${label}: hash_version ${c.hash_version}`);
    pruefe(c.canonical_content === canonicalizeForHashV3(body), `${label}: canonical_content passt nicht zum Text`);
    pruefe((await hashBodyMetaV3(body, meta)) === c.hash, `${label}: Hash v3 lässt sich nicht nachrechnen`);
    pruefe(c.signing_key_id === activeKeyId(), `${label}: Schlüssel ${c.signing_key_id} ist nicht der Testschlüssel ${activeKeyId()}`);
    pruefe(verifyCertificateSignature(c.hash, c.signing_key_id, c.signature), `${label}: Signatur ungültig`);
    const textHash = await certificateTextHash(c);
    for (const s of c.signoffs) {
      pruefe(s.confirmed_text_hash === textHash, `${label}: Freigabe Slot ${s.slot} nicht an den versiegelten Text gebunden`);
    }

    if (renderSealed) {
      // Der ganze Weg wie in der Test-App: PDF rendern, Text extrahieren, /api/verify nachbauen.
      const fakeDb = {
        from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: c.signoffs }) }) }) }),
      };
      const pdf = await renderSealed(fakeDb, c, null);
      const text = await extractPdfText(pdf.buffer);
      const rawBody = extractBodyBetweenSentinels(text);
      if (pruefe(rawBody !== null, `${label}: PDF ohne Body-Marker`) && rawBody !== null) {
        const rawMeta = extractMetaBetweenSentinels(text);
        const parsedMeta = rawMeta ? decodeMetaBlock(rawMeta) : null;
        const metaHashV3 = parsedMeta ? await hashBodyMetaV3(rawBody, parsedMeta) : null;
        const metaHash = parsedMeta ? await hashBodyMetaV2(rawBody, parsedMeta) : null;
        const bodyHash = await sha256(canonicalizeForHash(rawBody));
        const rawSig = extractSignatureBetweenSentinels(text);
        const parsedSig = rawSig ? decodeSignatureBlock(rawSig) : null;
        const signatureValid = parsedSig !== null && [metaHashV3, metaHash].some(
          (h) => h !== null && verifyCertificateSignature(h, parsedSig.keyId, parsedSig.signature));
        const match = [metaHashV3, metaHash, bodyHash].map((h) => (h ? byHash.get(h) : undefined)).find(Boolean);
        pruefe(!!match && match.id === c.id, `${label}: /verify fände das PDF nicht (berechnet ${metaHashV3})`);
        pruefe(signatureValid, `${label}: Signatur im PDF ungültig`);
        const ergebnis = match ? (match.status === "revoked" ? "revoked" : "verified") : "unknown";
        pruefe(ergebnis === (c.status === "revoked" ? "revoked" : "verified"), `${label}: /verify ergäbe «${ergebnis}»`);
      }
    }
    if (fehler.length === vorher) ok++;
  }

  let regOk = 0;
  for (const r of register) {
    const vorher = fehler.length;
    pruefe(verifyCertificateSignature(r.hash, r.signing_key_id, r.signature), `Register ${r.certificate_id}: Signatur ungültig`);
    pruefe(!certs.some((c) => c.id === r.certificate_id), `Register ${r.certificate_id}: Zeugnis steht noch in certificates`);
    if (fehler.length === vorher) regOk++;
  }

  console.log(`\nVersiegelte und widerrufene Zeugnisse: ${ok}/${certs.length} in Ordnung` +
    (OHNE_PDF ? " (ohne PDF-Rundlauf)" : " (Hash, Signatur, Freigaben, PDF-Rundlauf wie /api/verify)"));
  console.log(`Prüfregister (gelöschte Zeugnisse): ${regOk}/${register.length} in Ordnung`);
  if (fehler.length) {
    console.log("\nFehler:");
    for (const f of fehler) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
  console.log("\nPRÜFUNG BESTANDEN");
}

// ============================================================================
// Ablauf
// ============================================================================

async function main() {
  const start = Date.now();
  loadTestEnv();
  console.log(`[seed-testdaten] ${DB_NAME} auf ${DB_HOST}:${PORT}, Ordner ${TESTDB_HOME}, Schlüssel ${activeKeyId()}`);
  pruefeZiel();

  if (MODUS_PRUEFEN) {
    await pruefen();
    console.log(`Dauer ${((Date.now() - start) / 1000).toFixed(1)} s`);
    return;
  }

  const n = Number(query(
    "select (select count(*) from auth.users) + (select count(*) from public.organizations)" +
      " + (select count(*) from public.companies) + (select count(*) from public.certificates);"));
  if (n > 0 && !NUR_SQL) {
    fail("Die Datenbank enthält schon Daten. Frisch aufbauen: node scripts/testdb.mjs neu");
  }

  const bausteine = queryJson<PhraseBlock[]>(`
    select coalesce(json_agg(p order by p.category, p.subcategory nulls first, p.employee_type, p.gender,
                                       p.rating, p.tempus, p.variant, p.text), '[]')
      from (select id, category, subcategory, employee_type, gender, rating, variant, text, tempus
              from public.phrase_blocks where active) p;`);
  if (bausteine.length < 100) fail(`Nur ${bausteine.length} aktive Bausteine. Sind alle Migrationen eingespielt?`);

  const { personen, zeugnisse } = baueDaten(bausteine);
  await freigabenUndSiegel(zeugnisse);
  const text = schreibeSql(personen, zeugnisse);

  mkdirSync(TESTDB_HOME, { recursive: true });
  const seedFile = path.join(TESTDB_HOME, "seed.sql");
  writeFileSync(seedFile, text, "utf8");
  const kontenFile = path.join(TESTDB_HOME, "testkonten.txt");
  writeFileSync(kontenFile, schreibeKonten(zeugnisse), "utf8");
  console.log(`[seed-testdaten] ${seedFile} geschrieben (${(text.length / 1024).toFixed(0)} KB, SHA-256 ${hex(text).slice(0, 16)}…)`);

  if (NUR_SQL) {
    console.log("[seed-testdaten] --nur-sql: nichts eingespielt.");
    return;
  }

  psql(["-q", "--single-transaction", "-f", seedFile], "");
  const zahlen = query(`select string_agg(t || ' ' || n, ', ') from (
      select 'Organisationen' t, count(*) n from public.organizations union all
      select 'Firmen', count(*) from public.companies union all
      select 'Konten', count(*) from public.profiles union all
      select 'Mitarbeitende', count(*) from public.employees union all
      select 'Zeugnisse', count(*) from public.certificates union all
      select 'im Prüfregister', count(*) from public.certificate_register) x;`);
  console.log(`[seed-testdaten] eingespielt: ${zahlen}`);
  console.log(`[seed-testdaten] ${kontenFile} geschrieben. Fertig in ${((Date.now() - start) / 1000).toFixed(1)} s.`);
}

main().catch((err) => fail(err instanceof Error ? err.stack ?? err.message : String(err)));
