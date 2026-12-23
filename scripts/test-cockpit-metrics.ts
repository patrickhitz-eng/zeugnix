/**
 * Tests für die Zahlen ans Produkt-Cockpit — lib/cockpit/ und lib/health/checks.ts.
 *
 * Ausführen:
 *   npm run test:cockpit   (bzw. npx tsx scripts/test-cockpit-metrics.ts)
 *
 * GET /internal/metrics gibt Geschäftszahlen heraus. Die Schranke darf nur eine
 * lokale Anfrage mit richtigem Token durchlassen, und die Antwort darf nie mehr
 * enthalten als Zahlen, Tage und feste Namen. Läuft darum im `prebuild` mit.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { COCKPIT_PATH, NOT_FOUND_PATH, TOKEN_PATTERN, cockpitAllowed, tokenState } from "../lib/cockpit/gate";
import {
  EXTRA_NAMES,
  assertCountsOnly,
  buildPayload,
  createSnapshot,
  resolveEnv,
  type CockpitPayload,
} from "../lib/cockpit/payload";
import { STARTED_VERSION, readCommit } from "../lib/cockpit/version";
import { checkEnv, checkFonts, checkSigning, cockpitChecks } from "../lib/health/checks";

let passed = 0;
let failed = 0;

function eq(name: string, actual: unknown, expected: unknown) {
  if (actual === expected) {
    console.log(`  ✓ ${name}`);
    passed++;
  } else {
    console.log(`  ✗ ${name} — erwartet ${JSON.stringify(expected)}, war ${JSON.stringify(actual)}`);
    failed++;
  }
}

function ok(name: string, condition: boolean) {
  eq(name, condition, true);
}

/** Der Fehler, den fn wirft, oder null. */
function thrown(fn: () => unknown): { code?: string; message: string } | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error as { code?: string; message: string };
  }
}

const T = "Abc_123-".repeat(6).slice(0, 43);

/* ---------------------------------------------------------------- Schranke */

function testGate() {
  console.log("\nAdressen und Token");
  eq("Pfad", COCKPIT_PATH, "/internal/metrics");
  eq("Ziel für alles andere", NOT_FOUND_PATH, "/nicht-vorhanden-404");
  eq("Muster", TOKEN_PATTERN.source, "^[A-Za-z0-9_-]{43,}$");
  eq("kein Token", tokenState(undefined), "fehlt");
  eq("leerer Token", tokenState(""), "fehlt");
  eq("nur Leerzeichen", tokenState("  "), "fehlt");
  eq("42 Zeichen", tokenState(T.slice(0, 42)), "ungueltig");
  eq("43 Zeichen mit unerlaubtem Zeichen", tokenState(`${T.slice(0, 42)}!`), "ungueltig");
  eq("43 Zeichen", tokenState(T), "ok");

  console.log("\ncockpitAllowed");
  const req = (headers: Record<string, string> = {}, method = "GET") => ({
    method,
    headers: new Headers({ authorization: `Bearer ${T}`, ...headers }),
  });
  // Next.js setzt `x-forwarded-for` bei jeder Anfrage selbst aus der Verbindung,
  // eine lokale Abfrage kommt darum mit der Loopback-Adresse an.
  eq("GET mit richtigem Token", cockpitAllowed(req({ "x-forwarded-for": "127.0.0.1" }), T), true);
  eq("ohne x-forwarded-for", cockpitAllowed(req(), T), true);
  eq("x-forwarded-for ::1", cockpitAllowed(req({ "x-forwarded-for": "::1" }), T), true);
  eq("x-forwarded-for ::ffff:127.0.0.1", cockpitAllowed(req({ "x-forwarded-for": "::ffff:127.0.0.1" }), T), true);
  eq("kein Token gesetzt", cockpitAllowed(req(), undefined), false);
  eq("Token zu kurz, auch wenn der Kopf passt", cockpitAllowed(req({ authorization: "Bearer kurz" }), "kurz"), false);
  eq("falscher Token", cockpitAllowed(req({ authorization: `Bearer ${"x".repeat(43)}` }), T), false);
  eq("ohne Kopf", cockpitAllowed({ method: "GET", headers: new Headers() }, T), false);
  eq("ohne «Bearer »", cockpitAllowed(req({ authorization: T }), T), false);
  eq("zwei Leerzeichen nach «Bearer»", cockpitAllowed(req({ authorization: `Bearer  ${T}` }), T), false);
  // `Headers` schneidet Leerzeichen am Rand selbst ab (wie HTTP). Darum hier ein
  // nachgebauter Kopf, der den Wert unverändert liefert.
  const raw = { get: () => `Bearer ${T} `, has: (name: string) => name === "authorization" } as unknown as Headers;
  eq("Leerzeichen hinter dem Token", cockpitAllowed({ method: "GET", headers: raw }, T), false);
  // Über nginx: `X-Real-IP` ist immer gesetzt, `X-Forwarded-For` wird angehängt.
  const rejected: [string, Record<string, string>][] = [
    ["x-real-ip gesetzt", { "x-real-ip": "203.0.113.7" }],
    ["x-real-ip leer", { "x-real-ip": "" }],
    ["x-real-ip 127.0.0.1", { "x-real-ip": "127.0.0.1" }],
    ["x-real-ip neben lokalem x-forwarded-for", { "x-real-ip": "203.0.113.7", "x-forwarded-for": "127.0.0.1" }],
    ["x-forwarded-for leer", { "x-forwarded-for": "" }],
    ["x-forwarded-for fremde Adresse", { "x-forwarded-for": "203.0.113.7" }],
    ["gefälschte Loopback vorne", { "x-forwarded-for": "127.0.0.1, 203.0.113.7" }],
    ["Loopback hinten in einer Liste", { "x-forwarded-for": "203.0.113.7, 127.0.0.1" }],
    ["x-forwarded-for 127.0.0.2", { "x-forwarded-for": "127.0.0.2" }],
  ];
  for (const [name, headers] of rejected) eq(name, cockpitAllowed(req(headers), T), false);
  for (const method of ["HEAD", "POST", "OPTIONS"]) {
    eq(`Methode ${method}`, cockpitAllowed(req({}, method), T), false);
  }
}

/* ---------------------------------------------------------------- Antwort */

/** So antwortet public.cockpit_kennzahlen(). */
function kennzahlen() {
  return {
    counters: { items: 12, accounts: 5, logins: 40 },
    daily: {
      items: [["2026-12-22", 2], ["2026-12-23", 1]],
      accounts: [] as unknown[],
      logins: [["2026-12-23", 3]],
    },
    extras: {
      organisationen: 1,
      firmen: 2,
      entwurf: 3,
      bei_vorgesetzten: 4,
      bewertung_eingegangen: 5,
      widerrufen: 6,
      einladungen: 7,
      einladungen_abgegeben: 8,
      echtheitspruefungen: 9,
      aktive_konten_7_tage: 10,
    },
  };
}

const NOW = new Date("2026-12-23T10:00:00.000Z");
const VERSION = { commit: "abc1234", startedAt: "2026-12-23T08:00:00.000Z" };
const CHECKS = { schriften: true, umgebung: true, signatur: false };

function build(data: unknown): CockpitPayload {
  return buildPayload({ kennzahlen: data, now: NOW, env: "test", version: VERSION, checks: CHECKS });
}

/** Die gültige Antwort, an einer Stelle verbogen. */
function bent(change: (data: any) => void): unknown {
  const data = kennzahlen();
  change(data);
  return data;
}

function testBuild() {
  console.log("\nbuildPayload");
  const payload = build(kennzahlen());
  eq("schema", payload.schema, 1);
  eq("product", payload.product, "zeugnio");
  eq("env", payload.env, "test");
  eq("generatedAt", payload.generatedAt, "2026-12-23T10:00:00.000Z");
  eq("version unverändert", JSON.stringify(payload.version), JSON.stringify(VERSION));
  eq("health.db", payload.health.db, true);
  eq("health.checks unverändert", JSON.stringify(payload.health.checks), JSON.stringify(CHECKS));
  eq("labels.items", payload.labels.items, "Zeugnisse");
  eq("counters", JSON.stringify(payload.counters), JSON.stringify(kennzahlen().counters));
  eq("daily", JSON.stringify(payload.daily), JSON.stringify(kennzahlen().daily));
  eq(
    "extras: genau die zehn Anzeigenamen mit ihren Werten",
    JSON.stringify(payload.extras),
    JSON.stringify({
      Organisationen: 1,
      Firmen: 2,
      "Zeugnisse im Entwurf": 3,
      "Zeugnisse bei Vorgesetzten": 4,
      "Bewertung eingegangen": 5,
      "Widerrufene Zeugnisse": 6,
      "Einladungen an Vorgesetzte": 7,
      "Einladungen abgegeben": 8,
      Echtheitsprüfungen: 9,
      "aktive Konten 7 Tage": 10,
    }),
  );
  eq("EXTRA_NAMES hat zehn Einträge", Object.keys(EXTRA_NAMES).length, 10);
  eq("kein security-Block", "security" in payload, false);
  ok("assertCountsOnly lässt sie durch", thrown(() => assertCountsOnly(payload)) === null);

  console.log("\nbuildPayload weist fremde Formen ab");
  const cases: [string, unknown][] = [
    ["zusätzlicher Schlüssel in counters", bent((d) => (d.counters.leads = 1))],
    ["zusätzlicher Schlüssel in extras", bent((d) => (d.extras.email = 1))],
    ["zusätzlicher Schlüssel in daily", bent((d) => (d.daily.leads = []))],
    ["zusätzlicher Schlüssel oben", bent((d) => (d.security = {}))],
    ["fehlender Schlüssel", bent((d) => delete d.counters.logins)],
    ["fehlende Zusatzzahl", bent((d) => delete d.extras.firmen)],
    ["negative Zahl", bent((d) => (d.counters.items = -1))],
    ["1.5", bent((d) => (d.extras.entwurf = 1.5))],
    ["Zahl als Text", bent((d) => (d.counters.accounts = "5"))],
    ["Tag 2026-02-30", bent((d) => (d.daily.items = [["2026-02-30", 1]]))],
    ["Tag mit Uhrzeit", bent((d) => (d.daily.items = [["2026-12-23T00:00:00Z", 1]]))],
    ["Tagesreihe ist keine Liste", bent((d) => (d.daily.logins = {}))],
    ["Tagespaar mit drittem Wert", bent((d) => (d.daily.logins = [["2026-12-23", 1, "x"]]))],
    ["keine Antwort", null],
  ];
  for (const [name, data] of cases) eq(name, thrown(() => build(data))?.code, "COCKPIT_SHAPE");
  const leak = thrown(() => build(bent((d) => (d.extras["max@example.invalid"] = 1))));
  ok("Meldung nennt keinen fremden Schlüssel", leak !== null && !leak.message.includes("max@example.invalid"));
}

function testAllowlist() {
  console.log("\nassertCountsOnly (letzte Schranke)");
  const bendPayload = (change: (p: any) => void) => {
    const payload = structuredClone(build(kennzahlen()));
    change(payload);
    return thrown(() => assertCountsOnly(payload));
  };
  const cases: [string, (p: any) => void][] = [
    ["zusätzlicher Schlüssel security", (p) => (p.security = {})],
    ["Mailadresse als Schlüssel in extras", (p) => (p.extras["max@example.invalid"] = 1)],
    ["Mailadresse als Wert in extras", (p) => (p.extras.Firmen = "max@example.invalid")],
    ["Mailadresse als env", (p) => (p.env = "max@example.invalid")],
    ["Mailadresse als commit", (p) => (p.version.commit = "max@example.invalid")],
    ["Mailadresse als Tag", (p) => (p.daily.items = [["max@example.invalid", 1]])],
    ["anderes Produkt", (p) => (p.product = "benchmark")],
    ["anderes Etikett", (p) => (p.labels.items = "max@example.invalid")],
    ["Prüfung als Text", (p) => (p.health.checks.signatur = "max@example.invalid")],
    ["fehlende Prüfung", (p) => delete p.health.checks.umgebung],
    ["generatedAt keine ISO-Zeit", (p) => (p.generatedAt = "heute")],
  ];
  for (const [name, change] of cases) {
    const error = bendPayload(change);
    ok(name, error?.code === "COCKPIT_ALLOWLIST" && !error.message.includes("max@example.invalid"));
  }
  ok("commit null ist erlaubt", bendPayload((p) => (p.version.commit = null)) === null);
}

function testEnv() {
  console.log("\nresolveEnv");
  eq("COCKPIT_ENV gültig", resolveEnv({ COCKPIT_ENV: "test", NODE_ENV: "production" }), "test");
  eq("COCKPIT_ENV ungültig, NODE_ENV production", resolveEnv({ COCKPIT_ENV: "x", NODE_ENV: "production" }), "production");
  eq("leer", resolveEnv({}), "development");
}

/* ---------------------------------------------------------------- Zwischenspeicher */

async function testSnapshot() {
  console.log("\ncreateSnapshot");
  let clock = 1_000_000;
  let runs = 0;
  let fail = false;
  const snapshot = createSnapshot({
    collect: async () => {
      runs++;
      if (fail) throw new Error("kaputt");
      return runs;
    },
    now: () => clock,
  });
  eq("erster Aufruf holt", await snapshot(), 1);
  clock += 30_000;
  eq("innerhalb 30 s nicht neu", await snapshot(), 1);
  clock += 1;
  eq("nach 30 001 ms neu", await snapshot(), 2);
  clock += 30_001;
  const [a, b] = await Promise.all([snapshot(), snapshot()]);
  ok("zwei gleichzeitige Aufrufe teilen eine Runde", a === 3 && b === 3 && runs === 3);
  clock -= 1;
  eq("Uhr springt zurück: holt neu", await snapshot(), 4);
  clock += 30_001;
  fail = true;
  eq("Fehler kommt an", await snapshot().catch((e: Error) => e.message), "kaputt");
  fail = false;
  eq("Fehler wird nicht gespeichert", await snapshot(), 6);
}

/* ---------------------------------------------------------------- Prüfungen und Version */

function testChecks() {
  console.log("\nPrüfungen (gemeinsam mit /api/health)");
  // Wegwerf-Werte, nur in diesem Prozess.
  const required = [
    "DATA_API_URL",
    "DATA_API_JWT_SECRET",
    "ZEUGNIO_AUTH_SECRET",
    "RESEND_API_KEY",
    "NEXT_PUBLIC_SITE_URL",
    "CRON_SECRET",
  ];
  for (const name of [...required, "ZEUGNIO_SIGNING_PRIVATE_KEY"]) process.env[name] = "wegwerf";
  eq("checkFonts", checkFonts(), "ok");
  eq("checkEnv", checkEnv(), "ok");
  eq("checkSigning", checkSigning(), "ok");
  eq("alle wahr", JSON.stringify(cockpitChecks()), JSON.stringify({ schriften: true, umgebung: true, signatur: true }));

  delete process.env.ZEUGNIO_SIGNING_PRIVATE_KEY;
  eq("ohne Schlüssel: Wortlaut", checkSigning(), "kein Schlüssel gesetzt");
  eq("ohne Schlüssel: signatur false", cockpitChecks().signatur, false);

  delete process.env.DATA_API_URL;
  eq("ohne DATA_API_URL: Wortlaut", checkEnv(), "unvollständig (DATA_API_URL)");
  eq("ohne DATA_API_URL: umgebung false", cockpitChecks().umgebung, false);
}

function testVersion() {
  console.log("\nVersion");
  const dir = mkdtempSync(path.join(tmpdir(), "cockpit-ohne-git-"));
  try {
    eq("Ordner ohne Git", readCommit(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  eq("Ordner fehlt", readCommit(path.join(dir, "weg")), null);
  ok("im Repo 7 Hex-Zeichen", /^[0-9a-f]{7}$/.test(readCommit() ?? ""));
  eq("STARTED_VERSION.commit", STARTED_VERSION.commit, readCommit());
  const { startedAt } = STARTED_VERSION;
  ok("startedAt ist eine ISO-Zeit", new Date(startedAt).toISOString() === startedAt);
  ok("startedAt nicht nach jetzt", Date.parse(startedAt) <= Date.now());
}

async function main() {
  testGate();
  testBuild();
  testAllowlist();
  testEnv();
  await testSnapshot();
  testChecks();
  testVersion();
  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
