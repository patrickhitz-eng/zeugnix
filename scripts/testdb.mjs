#!/usr/bin/env node
// Lokale Testumgebung von zeugnio auf einem Windows-Rechner, nur mit KÜNSTLICHEN Daten.
// Plan: .claude/plans/2026-12-07-testdatenbank-lokal.md, Abschnitt B1.
//
//   node scripts/testdb.mjs <befehl>
//
//   pruefen            sucht psql, initdb, pg_ctl, postgres und postgrest.exe, meldet Fehlendes
//   aufbau             Cluster anlegen (127.0.0.1:54329, trust), Rollen wie bei nine, Schema aus
//                      den Migrationen, .env mit eigenen Geheimnissen. Postgres läuft danach.
//   start | stopp      PostgreSQL und PostgREST (13011) starten bzw. beenden; stopp beendet auch
//                      eine liegengebliebene App auf 3100
//   daten              ruft scripts/seed-testdaten.ts auf (künstliche Daten)
//   neu [--ohne-daten] stopp, Cluster löschen, aufbau, start, daten
//   app                next dev -p 3100 mit den Variablen aus TESTDB_HOME/.env (Vordergrund)
//   anmelden <mail>    offener Anmeldecode 123456 für diese Adresse, 15 Minuten gültig
//   status             Ports, Prozesse, Grösse, Zeilen pro Tabelle
//   psql               psql als nmd_zeugnio auf zeugnio_test
//   tests              SQL-Testreihen (scripts/test-*.sql) und Prüfskripte 903, 907, 912
//
// Ordner: TESTDB_HOME (Standard $HOME/zeugnio-test) mit pg/, run/, uploads/, .env, seed.sql,
// testkonten.txt.
//
// SCHUTZGELÄNDER (fest eingebaut, nicht nur dokumentiert):
//   - Jede Verbindung geht ausdrücklich auf -h 127.0.0.1 -p 54329 -d zeugnio_test. DATABASE_URL,
//     DATA_API_URL, PG* und PGRST_* aus der aufrufenden Umgebung werden entfernt bzw. für
//     Kindprozesse mit den lokalen Werten überschrieben.
//   - daten und neu brechen ab, wenn die Datenbank nicht zeugnio_test auf Port 54329 ist.
//   - neu löscht nur TESTDB_HOME/pg, und nur mit der Marker-Datei, die aufbau anlegt.
//   - Dieses Skript liest und schreibt .env.local nie.
import { spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// --- Feste Schnittstelle ------------------------------------------------------------------
const HOST = "127.0.0.1";
const PG_PORT = 54329;
const DB_NAME = "zeugnio_test";
const APP_USER = "nmd_zeugnio";
const SUPERUSER = "postgres";
const API_PORT = 13011;
const API_ADMIN_PORT = 13012;
// 3100 ist die feste Vorgabe. Auf dem Dell belegt pm2 (finanz-assistent) denselben Port
// (Stand 08.12.2026); dann mit TESTDB_APP_PORT ausweichen. Fremde Prozesse werden nie beendet.
const APP_PORT = Number(process.env.TESTDB_APP_PORT) || 3100;
const LOGIN_CODE = "123456";
const MARKER_NAME = ".zeugnio-testdb-marker";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TESTDB_HOME = path.resolve(process.env.TESTDB_HOME?.trim() || path.join(homedir(), "zeugnio-test"));
const PG_DIR = path.join(TESTDB_HOME, "pg");
const RUN_DIR = path.join(TESTDB_HOME, "run");
const UPLOAD_DIR = path.join(TESTDB_HOME, "uploads");
const ENV_FILE = path.join(TESTDB_HOME, ".env");
const POSTGREST_CONF = path.join(RUN_DIR, "postgrest.conf");
const POSTGREST_PID = path.join(RUN_DIR, "postgrest.pid");
const APP_PID = path.join(RUN_DIR, "app.pid");
const SEED_SCRIPT = path.join(REPO, "scripts", "seed-testdaten.ts");
const LOCAL_DATABASE_URL = `postgresql://${APP_USER}@${HOST}:${PG_PORT}/${DB_NAME}`;
const LOCAL_DATA_API_URL = `http://${HOST}:${API_PORT}`;
const IS_WIN = process.platform === "win32";
const EXE = IS_WIN ? ".exe" : "";

// Variablen, die die App liest (grep über app/, lib/, middleware.ts). Alle, die in einer
// .env.local auf Prod zeigen könnten, setzt `app` ausdrücklich: Prozess-Variablen schlagen
// .env.local, auch leere (@next/env übernimmt einen Wert nur, wenn der Name fehlt).
const APP_ENV_LEER = [
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "EMAIL_REPLY_TO",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "CSP_REPORT_ONLY",
  // Aus der Zeit vor B2, der Code liest sie nicht mehr; leer, damit nichts Altes durchrutscht.
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "ZEUGNIO_AUTH",
];
const ENV_PFLICHT = [
  "DATA_API_URL",
  "DATA_API_JWT_SECRET",
  "ZEUGNIO_AUTH_SECRET",
  "CRON_SECRET",
  "ZEUGNIO_SIGNING_PRIVATE_KEY",
  "ZEUGNIO_SIGNING_PUBLIC_KEYS",
  "NEXT_PUBLIC_SITE_URL",
  "DATABASE_URL",
  "ZEUGNIO_UPLOAD_DIR",
];

// --- Ausgabe ------------------------------------------------------------------------------
const log = (msg) => console.log(`[testdb] ${msg}`);
const info = (msg) => console.log(`         ${msg}`);
const warn = (msg) => console.log(`[testdb] WARNUNG: ${msg}`);
class Abbruch extends Error {
  constructor(msg, code = 1) {
    super(msg);
    this.code = code;
  }
}
const fail = (msg, code = 1) => {
  throw new Abbruch(msg, code);
};

// --- Umgebung für Kindprozesse ------------------------------------------------------------
/** Name der PATH-Variable, wie Windows sie führt («Path»). */
function pathKey(env) {
  return Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
}

/**
 * Saubere Umgebung: ohne DATABASE_URL, DATA_API_URL, PG* und PGRST_* der aufrufenden Shell,
 * damit kein Kindprozess (psql, PostgREST, migrate.mjs, Datenskript) versehentlich woanders
 * hin verbindet. Das pg-bin steht vorne im PATH (PostgREST braucht libpq.dll daraus).
 */
function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    const K = k.toUpperCase();
    if (K === "DATABASE_URL" || K === "DATA_API_URL") continue;
    if (K.startsWith("PG") || K.startsWith("PGRST_")) continue;
    env[k] = v;
  }
  const bin = tools().pgBin;
  if (bin) {
    const key = pathKey(env);
    env[key] = `${bin}${path.delimiter}${env[key] ?? ""}`;
  }
  env.PGCLIENTENCODING = "UTF8";
  env.PGCONNECT_TIMEOUT = "5";
  env.LC_MESSAGES = "C";
  return { ...env, ...extra };
}

// --- Werkzeuge finden ---------------------------------------------------------------------
let toolCache;
function pgBinState(bin) {
  if (!bin || !existsSync(path.join(bin, `postgres${EXE}`))) return { ok: false, fehlt: ["postgres"] };
  const fehlt = ["psql", "initdb", "pg_ctl"].filter((n) => !existsSync(path.join(bin, `${n}${EXE}`)));
  const share = path.join(bin, "..", "share");
  for (const rel of ["timezonesets", "timezone", path.join("extension", "uuid-ossp.control"), path.join("extension", "pgcrypto.control")]) {
    if (!existsSync(path.join(share, rel))) fehlt.push(`share/${rel.split(path.sep).join("/")}`);
  }
  let version = "";
  if (fehlt.length === 0) {
    const r = spawnSync(path.join(bin, `postgres${EXE}`), ["--version"], { encoding: "utf8" });
    version = (r.stdout ?? "").trim();
    if (!/\(PostgreSQL\) 17\./.test(version)) fehlt.push(`Version 17 (gefunden: ${version || "?"})`);
  }
  return { ok: fehlt.length === 0, fehlt, version };
}

function tools() {
  if (toolCache) return toolCache;
  const kandidaten = [];
  if (process.env.TESTDB_PG_BIN?.trim()) kandidaten.push(process.env.TESTDB_PG_BIN.trim());
  kandidaten.push(path.join(homedir(), "tools", "pgsql", "bin"));
  if (IS_WIN) kandidaten.push(path.join(process.env.ProgramFiles ?? "C:\\Program Files", "PostgreSQL", "17", "bin"));
  const geprueft = [];
  let pgBin = null;
  let pgVersion = "";
  for (const k of kandidaten) {
    const s = pgBinState(k);
    geprueft.push({ bin: k, ...s });
    if (s.ok && !pgBin) {
      pgBin = k;
      pgVersion = s.version;
    }
  }
  const postgrest =
    process.env.TESTDB_POSTGREST?.trim() || path.join(homedir(), "tools", "postgrest", `postgrest${EXE}`);
  toolCache = { pgBin, pgVersion, geprueft, postgrest: existsSync(postgrest) ? postgrest : null, postgrestGesucht: postgrest };
  return toolCache;
}

function bin(name) {
  const b = tools().pgBin;
  if (!b) fail("Keine vollständige PostgreSQL-17-Installation gefunden. Zuerst: node scripts/testdb.mjs pruefen");
  return path.join(b, `${name}${EXE}`);
}

// --- psql ---------------------------------------------------------------------------------
/**
 * psql, immer mit ausdrücklichem Host, Port und Datenbank. `sql` kommt über stdin.
 * Gibt { ok, status, stdout, stderr } zurück.
 */
function psql({ user = APP_USER, db = DB_NAME, sql, file, vars = {}, args = [], quiet = true }) {
  const a = ["-X", "-w", "-h", HOST, "-p", String(PG_PORT), "-U", user, "-d", db, "-v", "ON_ERROR_STOP=1"];
  if (quiet) a.push("-q");
  for (const [k, v] of Object.entries(vars)) a.push("-v", `${k}=${v}`);
  if (file) a.push("-f", file);
  a.push(...args);
  const r = spawnSync(bin("psql"), a, {
    input: sql ?? "",
    cwd: REPO,
    env: cleanEnv(),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) fail(`psql nicht startbar: ${r.error.message}`);
  return { ok: r.status === 0, status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function psqlOrFail(opts, was) {
  const r = psql(opts);
  if (!r.ok) {
    if (r.stdout.trim()) console.log(r.stdout.trimEnd());
    console.error(r.stderr.trimEnd());
    fail(`${was} ist gescheitert (Meldung oben).`);
  }
  return r;
}

/** Schutz: Ist die Gegenseite wirklich zeugnio_test auf 54329? */
function assertTestDb() {
  const r = psql({ sql: "select current_database() || '|' || inet_server_port();", args: ["-A", "-t"] });
  if (!r.ok) fail(`Keine Verbindung zu ${DB_NAME} auf ${HOST}:${PG_PORT}. Läuft der Cluster? (start)\n${r.stderr.trim()}`);
  const got = r.stdout.trim();
  if (got !== `${DB_NAME}|${PG_PORT}`) {
    fail(`Schutz: Die Verbindung landet bei «${got}», erwartet ist «${DB_NAME}|${PG_PORT}». Abbruch, nichts verändert.`);
  }
  return got;
}

// --- Prozesse und Ports -------------------------------------------------------------------
function portOffen(port, host = HOST, timeoutMs = 700) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** PIDs, die auf diesem TCP-Port lauschen (Windows: netstat -ano). */
function pidsAufPort(port) {
  if (!IS_WIN) {
    const r = spawnSync("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" });
    return [...new Set((r.stdout ?? "").split(/\s+/).filter(Boolean).map(Number))];
  }
  const r = spawnSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8" });
  const pids = new Set();
  for (const line of (r.stdout ?? "").split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    // Sprachunabhängig: Lauschende Sockets haben als Gegenstelle 0.0.0.0:0 bzw. [::]:0 (der
    // Zustand heisst je nach Sprache LISTENING oder ABHÖREN).
    if (f.length >= 5 && /^TCP/i.test(f[0]) && /^(0\.0\.0\.0|\[::\]):0$/.test(f[2]) && f[1].endsWith(`:${port}`)) {
      pids.add(Number(f[4]));
    }
  }
  return [...pids].filter((p) => p > 0);
}

/** Name und Befehlszeile eines Prozesses (oder null, wenn es ihn nicht gibt). */
function prozess(pid) {
  if (!pid) return null;
  if (!IS_WIN) {
    const r = spawnSync("ps", ["-o", "comm=,args=", "-p", String(pid)], { encoding: "utf8" });
    const t = (r.stdout ?? "").trim();
    return t ? { name: t.split(/\s+/)[0], cmd: t } : null;
  }
  const r = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { [Console]::OutputEncoding = [Text.Encoding]::UTF8; $p.Name; $p.CommandLine }`,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  const lines = (r.stdout ?? "").split(/\r?\n/);
  if (!lines[0]?.trim()) return null;
  return { name: lines[0].trim(), cmd: lines.slice(1).join(" ").trim() };
}

function killTree(pid) {
  if (!pid) return;
  if (IS_WIN) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true });
  else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        /* schon weg */
      }
    }
  }
}

function readPid(file) {
  try {
    const n = Number(readFileSync(file, "utf8").trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Startet pg_ctl und wartet auf sein Ende. Unter Windows NICHT «detached»: Dann hätte pg_ctl
 * keine Konsole, und das cmd.exe, über das es den Postmaster startet, bekäme ein neues,
 * SICHTBARES Konsolenfenster. Wer das schliesst oder darin Strg+C drückt, beendet die
 * Datenbank (so geschehen am 08.12.2026, Exit 0xC000013A). Mit windowsHide und umgeleiteter
 * Ausgabe setzt Node CREATE_NO_WINDOW: pg_ctl bekommt eine eigene, unsichtbare Konsole, die
 * der Postmaster erbt. Kein Fenster, und kein Strg+C aus einer anderen Konsole erreicht ihn.
 * Den Lauf dieses Skripts überlebt er trotzdem: Node legt nur das direkte Kind (pg_ctl) in
 * sein Job-Objekt, Enkel brechen still aus (SILENT_BREAKAWAY_OK), und pg_ctl endet ohnehin.
 */
function runHiddenWait(cmd, args, logFile, env) {
  return new Promise((resolve) => {
    const fd = openSync(logFile, "a");
    const child = spawn(cmd, args, { stdio: ["ignore", fd, fd], env, windowsHide: true, cwd: TESTDB_HOME });
    child.once("error", (e) => {
      closeSync(fd);
      resolve({ status: -1, error: e });
    });
    child.once("exit", (status) => {
      closeSync(fd);
      resolve({ status });
    });
  });
}

function tail(file, n = 15) {
  try {
    return readFileSync(file, "utf8").split(/\r?\n/).slice(-n).join("\n");
  } catch {
    return "(kein Protokoll)";
  }
}

// --- .env der Testumgebung ----------------------------------------------------------------
function parseEnvFile(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

function readTestEnv() {
  const env = parseEnvFile(ENV_FILE);
  const fehlt = ENV_PFLICHT.filter((k) => !env[k]);
  if (fehlt.length) fail(`${ENV_FILE} fehlt oder ist unvollständig (${fehlt.join(", ")}). Zuerst: aufbau`);
  if (env.DATA_API_URL !== LOCAL_DATA_API_URL || env.DATABASE_URL !== LOCAL_DATABASE_URL) {
    fail(`Schutz: DATA_API_URL/DATABASE_URL in ${ENV_FILE} zeigen nicht auf die lokale Testumgebung. Datei löschen und aufbau erneut.`);
  }
  return env;
}

function writeTestEnv() {
  const alt = parseEnvFile(ENV_FILE);
  const vollstaendig = ENV_PFLICHT.every((k) => alt[k]) && alt.DATA_API_URL === LOCAL_DATA_API_URL;
  if (vollstaendig) {
    info(`${ENV_FILE} gibt es schon, Geheimnisse bleiben (neue: Datei löschen, dann aufbau/neu).`);
    return;
  }
  const secret = () => randomBytes(48).toString("base64");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const keyId = createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex").slice(0, 16);
  const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
  const lines = [
    "# zeugnio – LOKALE Testumgebung (scripts/testdb.mjs). Nur künstliche Daten.",
    "# Alle Geheimnisse hier sind eigens erzeugt und gelten nur für diesen Rechner.",
    `# Erzeugt am ${new Date().toISOString()}. Kein RESEND_API_KEY: die App verschickt keine Mails.`,
    `DATABASE_URL=${LOCAL_DATABASE_URL}`,
    `DATA_API_URL=${LOCAL_DATA_API_URL}`,
    `DATA_API_JWT_SECRET=${secret()}`,
    `ZEUGNIO_AUTH_SECRET=${secret()}`,
    `CRON_SECRET=${secret()}`,
    "# Ed25519, Base64-verpacktes PKCS8-PEM wie aus scripts/generate-signing-key.ts",
    `# Key-ID des Testschlüssels: ${keyId}`,
    `ZEUGNIO_SIGNING_PRIVATE_KEY=${b64(privPem)}`,
    "# JSON { label: Base64-PEM } wie in lib/crypto/signing.ts; hier der eigene öffentliche Schlüssel",
    `ZEUGNIO_SIGNING_PUBLIC_KEYS={"testdb":"${b64(pubPem)}"}`,
    `NEXT_PUBLIC_SITE_URL=http://localhost:${APP_PORT}`,
    `ZEUGNIO_UPLOAD_DIR=${UPLOAD_DIR}`,
    "",
  ];
  writeFileSync(ENV_FILE, lines.join("\n"), { mode: 0o600 });
  info(`${ENV_FILE} geschrieben (eigene Geheimnisse, Signatur-Key-ID ${keyId})`);
}

function writePostgrestConf(env) {
  const template = readFileSync(path.join(REPO, "deploy", "nine", "postgrest.conf.example"), "utf8");
  const ersatz = [
    [/^db-uri = ".*"$/m, `db-uri = "postgres://authenticator@${HOST}:${PG_PORT}/${DB_NAME}"`],
    [/^jwt-secret = ".*"$/m, `jwt-secret = "${env.DATA_API_JWT_SECRET}"`],
    [/^server-port = \d+$/m, `server-port = ${API_PORT}`],
    [/^admin-server-port = \d+$/m, `admin-server-port = ${API_ADMIN_PORT}`],
    [/^db-schemas = ".*"$/m, `db-schemas = "public"`],
    [/^openapi-mode = ".*"$/m, `openapi-mode = "disabled"`],
  ];
  let conf = template;
  for (const [re, line] of ersatz) {
    if (!re.test(conf)) fail(`Vorlage deploy/nine/postgrest.conf.example hat die Zeile ${re} nicht mehr. Skript anpassen.`);
    conf = conf.replace(re, () => line);
  }
  if (/["\\$\n]/.test(env.DATA_API_JWT_SECRET)) fail("DATA_API_JWT_SECRET enthält \", \\, $ oder einen Zeilenumbruch.");
  writeFileSync(
    POSTGREST_CONF,
    `## LOKALE Testumgebung, erzeugt von scripts/testdb.mjs aus deploy/nine/postgrest.conf.example.\n` +
      `## authenticator ohne Passwort: der Cluster lässt nur 127.0.0.1 herein (trust).\n\n${conf}`,
    { mode: 0o600 },
  );
}

// --- Befehle ------------------------------------------------------------------------------
async function cmdPruefen() {
  const t = tools();
  let ok = true;
  log("Werkzeuge");
  for (const g of t.geprueft) {
    if (g.ok) info(`ok     ${g.bin}  (${g.version})${g.bin === t.pgBin ? "  <- wird benutzt" : ""}`);
    else if (existsSync(g.bin)) info(`unvollständig  ${g.bin}  (fehlt: ${g.fehlt.join(", ")})`);
    else info(`fehlt  ${g.bin}`);
  }
  if (!t.pgBin) {
    ok = false;
    warn("Keine vollständige PostgreSQL-17-Installation. Einrichten (PowerShell):");
    info(`Invoke-WebRequest -Uri "https://get.enterprisedb.com/postgresql/postgresql-17.12-1-windows-x64-binaries.zip" -OutFile "$HOME\\Downloads\\pgsql17.zip"`);
    info(`Expand-Archive -Path "$HOME\\Downloads\\pgsql17.zip" -DestinationPath "$HOME\\tools" -Force`);
    info("Das Zip enthält den Ordner pgsql mit bin, lib und share (share/extension und share/timezonesets müssen dabei sein).");
  }
  if (t.postgrest) {
    const r = spawnSync(t.postgrest, ["--version"], { encoding: "utf8", env: cleanEnv(), windowsHide: true });
    const v = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split(/\r?\n/)[0];
    if (r.status === 0) info(`ok     ${t.postgrest}  (${v})`);
    else {
      ok = false;
      warn(`${t.postgrest} startet nicht (Status ${r.status}). Unter Windows braucht es libpq.dll aus dem PostgreSQL-bin im PATH.`);
    }
  } else {
    ok = false;
    info(`fehlt  ${t.postgrestGesucht}`);
    warn("PostgREST fehlt. Einrichten (PowerShell):");
    info(`Invoke-WebRequest -Uri "https://github.com/PostgREST/postgrest/releases/download/v16.5/postgrest-v16.5-windows-x86-64.zip" -OutFile "$HOME\\Downloads\\postgrest.zip"`);
    info(`Expand-Archive -Path "$HOME\\Downloads\\postgrest.zip" -DestinationPath "$HOME\\tools\\postgrest" -Force`);
  }
  for (const [name, rel] of [
    ["next", "node_modules/next/dist/bin/next"],
    ["tsx", "node_modules/tsx/dist/cli.mjs"],
  ]) {
    if (existsSync(path.join(REPO, rel))) info(`ok     ${name} (node_modules)`);
    else {
      ok = false;
      warn(`${name} fehlt in node_modules. Im Repo: npm ci`);
    }
  }
  if (!existsSync(SEED_SCRIPT)) info("Hinweis: scripts/seed-testdaten.ts gibt es (noch) nicht. «daten» bricht dann mit Hinweis ab.");
  log(`Ordner: ${TESTDB_HOME}${existsSync(PG_DIR) ? " (Cluster vorhanden)" : " (noch kein Cluster)"}`);
  for (const [port, was] of [
    [PG_PORT, "PostgreSQL"],
    [API_PORT, "PostgREST"],
    [APP_PORT, "App"],
  ]) {
    if (await portOffen(port)) {
      const pr = prozess(pidsAufPort(port)[0]);
      info(`Port ${port} (${was}) ist belegt${pr ? ` von ${pr.name}: ${pr.cmd.slice(0, 120)}` : ""}.`);
      if (port === APP_PORT) info("  Für die App ausweichen mit TESTDB_APP_PORT (z. B. 3110).");
    }
  }
  if (!ok) fail("Nicht alles da (siehe oben).");
  log("Alles da.");
}

async function pgLaeuft() {
  if (!existsSync(PG_DIR)) return false;
  const r = spawnSync(bin("pg_ctl"), ["status", "-D", PG_DIR], { encoding: "utf8", env: cleanEnv(), windowsHide: true });
  return r.status === 0;
}

async function pgStart() {
  if (await pgLaeuft()) {
    info("PostgreSQL läuft schon.");
    return;
  }
  if (await portOffen(PG_PORT)) fail(`Port ${PG_PORT} ist von einem fremden Prozess belegt (PID ${pidsAufPort(PG_PORT).join(", ") || "?"}).`);
  const logFile = path.join(RUN_DIR, "postgres.log");
  const r = await runHiddenWait(bin("pg_ctl"), ["start", "-D", PG_DIR, "-l", logFile, "-w", "-t", "60", "-s"], path.join(RUN_DIR, "pg_ctl.log"), cleanEnv());
  if (r.status !== 0) {
    console.error(tail(logFile));
    fail(`PostgreSQL startet nicht (pg_ctl Status ${r.status}). Protokoll: ${logFile}`);
  }
  info(`PostgreSQL läuft auf ${HOST}:${PG_PORT}`);
}

async function pgStop() {
  if (!existsSync(PG_DIR) || !(await pgLaeuft())) return false;
  const r = spawnSync(bin("pg_ctl"), ["stop", "-D", PG_DIR, "-m", "fast", "-w", "-t", "60", "-s"], {
    encoding: "utf8",
    env: cleanEnv(),
    windowsHide: true,
  });
  if (r.status !== 0) fail(`PostgreSQL liess sich nicht beenden.\n${r.stderr ?? ""}`);
  return true;
}

async function cmdAufbau() {
  const t = tools();
  if (!t.pgBin) fail("Keine vollständige PostgreSQL-17-Installation. Zuerst: pruefen");
  if (existsSync(PG_DIR)) fail(`Es gibt schon einen Cluster (${PG_DIR}). Alles frisch: node scripts/testdb.mjs neu`);
  mkdirSync(RUN_DIR, { recursive: true });
  mkdirSync(UPLOAD_DIR, { recursive: true });
  const t0 = Date.now();

  log(`1. Cluster anlegen (${t.pgVersion}, ${t.pgBin})`);
  const ini = spawnSync(
    bin("initdb"),
    ["-D", PG_DIR, "-U", SUPERUSER, "-A", "trust", "-E", "UTF8", "--no-locale", "--no-instructions"],
    { encoding: "utf8", env: cleanEnv(), windowsHide: true },
  );
  writeFileSync(path.join(RUN_DIR, "initdb.log"), `${ini.stdout ?? ""}${ini.stderr ?? ""}`);
  if (ini.status !== 0) {
    console.error(tail(path.join(RUN_DIR, "initdb.log")));
    rmSync(PG_DIR, { recursive: true, force: true });
    fail("initdb ist gescheitert (Meldung oben).");
  }
  writeFileSync(
    path.join(PG_DIR, MARKER_NAME),
    `Lokale zeugnio-Testdatenbank, angelegt von scripts/testdb.mjs am ${new Date().toISOString()}.\n` +
      "Nur künstliche Daten. «testdb.mjs neu» darf diesen Ordner löschen.\n",
  );
  const conf = [
    "",
    "# --- zeugnio-Testumgebung (scripts/testdb.mjs) ---",
    "# Nur 127.0.0.1, kein Socket. Anmeldung ohne Passwort (trust), siehe pg_hba.conf.",
    `listen_addresses = '${HOST}'`,
    `port = ${PG_PORT}`,
    "unix_socket_directories = ''",
    "max_connections = 40",
    "lc_messages = 'C'",
    "",
  ].join("\n");
  writeFileSync(path.join(PG_DIR, "postgresql.conf"), readFileSync(path.join(PG_DIR, "postgresql.conf"), "utf8") + conf);
  writeFileSync(
    path.join(PG_DIR, "pg_hba.conf"),
    "# zeugnio-Testumgebung: nur 127.0.0.1, ohne Passwort. Kein ::1, kein Netz.\n" +
      `host    all    all    ${HOST}/32    trust\n`,
  );
  info(`Cluster ${PG_DIR}, Superuser ${SUPERUSER}, nur ${HOST}:${PG_PORT}, trust`);

  log("2. Starten");
  await pgStart();

  log("3. Rollen und Datenbank wie bei nine");
  // Was nine vorgibt (Kopf von 900_0_nine_rollen.sql, deploy/nine/testinstanz.sh):
  //   nmd              gehört die Datenbank
  //   nmd_zeugnio      LOGIN, wechselt beim Anmelden sofort in nmd_zeugnio_rw
  //   nmd_zeugnio_rw   NOLOGIN, Eigentümerin von Schemas, Tabellen, Funktionen
  //   nmd_zeugnio_ro   NOLOGIN, hat CONNECT; Vorgabe-SELECT auf neue Tabellen in public
  //   pgadmin          LOGIN CREATEROLE (Verwaltungskonto, legt die Supabase-Rollen an)
  //   PUBLIC           kein CONNECT, kein TEMP auf der Datenbank
  psqlOrFail(
    {
      user: SUPERUSER,
      db: "postgres",
      sql: `
create role nmd nologin;
create role nmd_zeugnio_rw nologin;
create role nmd_zeugnio_ro nologin;
create role nmd_zeugnio login inherit;
grant nmd_zeugnio_rw to nmd_zeugnio with inherit true, set true;
alter role nmd_zeugnio set role = 'nmd_zeugnio_rw';
create role pgadmin login createrole;
-- pgadmin vergibt in 900_0/911_0 die Leserolle weiter (authenticator, zeugnio_auswertung).
grant nmd_zeugnio_ro to pgadmin with admin option, inherit false, set false;
create database ${DB_NAME} owner nmd encoding 'UTF8' template template0;
revoke all on database ${DB_NAME} from public;
grant connect on database ${DB_NAME} to nmd_zeugnio_ro, nmd_zeugnio_rw, pgadmin;
-- Schemas auth, extensions, auswertung legt die Schreibrolle selbst an.
grant create on database ${DB_NAME} to nmd_zeugnio_rw;
`,
    },
    "Rollen anlegen",
  );
  psqlOrFail(
    {
      user: SUPERUSER,
      sql: `
grant usage, create on schema public to nmd_zeugnio_rw;
alter default privileges for role nmd_zeugnio_rw in schema public grant select on tables to nmd_zeugnio_ro;
`,
    },
    "Rechte auf public",
  );
  info("nmd, nmd_zeugnio (-> nmd_zeugnio_rw), nmd_zeugnio_rw, nmd_zeugnio_ro, pgadmin; PUBLIC ohne CONNECT/TEMP");

  const lauf = (datei, user, vars = {}) => {
    const r = psql({ user, file: `supabase/${datei}`, vars });
    writeFileSync(path.join(RUN_DIR, `aufbau-${datei}.log`), `${r.stdout}\n${r.stderr}`);
    if (!r.ok) {
      console.error(r.stderr.trimEnd().split(/\r?\n/).slice(-12).join("\n"));
      fail(`${datei} (als ${user}) ist gescheitert. Protokoll: ${path.join(RUN_DIR, `aufbau-${datei}.log`)}`);
    }
    info(`${datei.padEnd(36)} ok (als ${user})`);
  };

  log("4. 900_0 und 900 (vor dem Schema)");
  lauf("900_0_nine_rollen.sql", "pgadmin", { app: APP_USER });
  lauf("900_nine_bootstrap.sql", APP_USER);

  log("5. Migrationen 0xx über scripts/migrate.mjs (ohne 007)");
  const m = spawnSync(process.execPath, [path.join("scripts", "migrate.mjs")], {
    cwd: REPO,
    env: cleanEnv({ DATABASE_URL: LOCAL_DATABASE_URL }),
    encoding: "utf8",
  });
  writeFileSync(path.join(RUN_DIR, "aufbau-migrate.log"), `${m.stdout ?? ""}\n${m.stderr ?? ""}`);
  if (m.status !== 0) {
    console.error(`${m.stdout ?? ""}${m.stderr ?? ""}`.trimEnd().split(/\r?\n/).slice(-15).join("\n"));
    fail("scripts/migrate.mjs ist gescheitert (Meldung oben).");
  }
  const anzahl = (m.stdout.match(/ … ok$/gm) ?? []).length;
  info(`${anzahl} Migrationen eingespielt`);

  log("6. Dateien ab 900 (nach dem Schema, Reihenfolge wie in Prod)");
  lauf("901_nine_rechte.sql", APP_USER);
  lauf("902_auth_bridge.sql", APP_USER);
  lauf("906_auth_eigen.sql", APP_USER);
  lauf("909_konto_loeschen_auth_users.sql", APP_USER, { ausfuehren: "1" });
  lauf("910_sitzung_14_tage.sql", APP_USER, { ausfuehren: "1" });
  lauf("911_0_auswertung_rolle.sql", "pgadmin", { app: APP_USER });
  lauf("911_auswertung.sql", APP_USER);
  info("ausgelassen: 007 (Supabase-Storage), 903/907/912 (Prüfskripte, siehe «tests»), 904/905/908 (Prod-Inventar)");

  log("7. .env der Testumgebung");
  writeTestEnv();
  writePostgrestConf(readTestEnv());
  info(`${POSTGREST_CONF} geschrieben`);

  assertTestDb();
  log(`Aufbau fertig in ${Math.round((Date.now() - t0) / 1000)} s. PostgreSQL läuft. Weiter: start (PostgREST), daten, app`);
}

async function postgrestLaeuft() {
  const pid = readPid(POSTGREST_PID);
  const p = prozess(pid);
  return p && /postgrest/i.test(p.name) ? pid : null;
}

async function cmdStart() {
  if (!existsSync(PG_DIR)) fail(`Kein Cluster unter ${PG_DIR}. Zuerst: aufbau`);
  mkdirSync(RUN_DIR, { recursive: true });
  log("PostgreSQL");
  await pgStart();
  assertTestDb();

  log("PostgREST");
  const t = tools();
  if (!t.postgrest) fail(`postgrest.exe fehlt (${t.postgrestGesucht}). Siehe: pruefen`);
  const env = readTestEnv();
  writePostgrestConf(env);
  const laufend = await postgrestLaeuft();
  if (laufend) {
    info(`PostgREST läuft schon (PID ${laufend}).`);
    return;
  }
  for (const port of [API_PORT, API_ADMIN_PORT]) {
    if (await portOffen(port)) fail(`Port ${port} ist belegt (PID ${pidsAufPort(port).join(", ") || "?"}). Zuerst: stopp`);
  }
  const logFile = path.join(RUN_DIR, "postgrest.log");
  const fd = openSync(logFile, "a");
  const child = spawn(t.postgrest, [POSTGREST_CONF], {
    detached: true,
    stdio: ["ignore", fd, fd],
    env: cleanEnv(),
    windowsHide: true,
    cwd: RUN_DIR,
  });
  closeSync(fd);
  child.unref();
  writeFileSync(POSTGREST_PID, String(child.pid));
  let exited = null;
  child.once("exit", (code) => {
    exited = code;
  });
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    if (exited !== null) break;
    try {
      const res = await fetch(`http://${HOST}:${API_ADMIN_PORT}/ready`);
      if (res.status === 200) {
        info(`PostgREST läuft auf ${LOCAL_DATA_API_URL} (PID ${child.pid}, bereit-Port ${API_ADMIN_PORT})`);
        // Das 'exit'-Ereignis hielte sonst den Prozess offen.
        child.removeAllListeners("exit");
        return;
      }
    } catch {
      /* noch nicht da */
    }
  }
  console.error(tail(logFile));
  killTree(child.pid);
  try {
    unlinkSync(POSTGREST_PID);
  } catch {
    /* egal */
  }
  fail(`PostgREST ist nicht bereit geworden${exited !== null ? ` (beendet mit Status ${exited})` : ""}. Protokoll: ${logFile}`);
}

/** PIDs auf dem App-Port, die zu diesem Repo gehören. */
function eigeneAppPids() {
  return pidsAufPort(APP_PORT).filter((p) => {
    const pr = prozess(p);
    return pr && pr.cmd.toLowerCase().includes(REPO.toLowerCase());
  });
}

async function stopApp() {
  let n = 0;
  const pid = readPid(APP_PID);
  if (pid && prozess(pid)) {
    killTree(pid);
    n++;
  }
  try {
    unlinkSync(APP_PID);
  } catch {
    /* egal */
  }
  // Waisen von next dev, die den Port halten (bekannte Falle unter Windows).
  for (const p of pidsAufPort(APP_PORT)) {
    const pr = prozess(p);
    // Nur Prozesse aus DIESEM Repo; ein anderes Projekt auf demselben Port bleibt unberührt.
    if (pr && /node/i.test(pr.name) && pr.cmd.toLowerCase().includes(REPO.toLowerCase())) {
      killTree(p);
      n++;
    } else if (pr) warn(`Port ${APP_PORT} hält ein fremder Prozess (${pr.name}, PID ${p}), nicht angefasst.`);
  }
  return n;
}

async function cmdStopp() {
  const app = await stopApp();
  if (app) info(`App (Port ${APP_PORT}) beendet.`);

  const pid = await postgrestLaeuft();
  if (pid) {
    killTree(pid);
    info(`PostgREST beendet (PID ${pid}).`);
  }
  try {
    unlinkSync(POSTGREST_PID);
  } catch {
    /* egal */
  }
  for (const port of [API_PORT, API_ADMIN_PORT]) {
    for (const p of pidsAufPort(port)) {
      const pr = prozess(p);
      if (pr && /postgrest/i.test(pr.name)) {
        killTree(p);
        info(`Liegengebliebenes PostgREST auf Port ${port} beendet (PID ${p}).`);
      } else if (pr) warn(`Port ${port} hält ein fremder Prozess (${pr.name}, PID ${p}), nicht angefasst.`);
    }
  }

  if (existsSync(PG_DIR) && tools().pgBin) {
    if (await pgStop()) info("PostgreSQL beendet.");
  }
  for (let i = 0; i < 20; i++) {
    const offen = [];
    for (const port of [PG_PORT, API_PORT]) if (await portOffen(port)) offen.push(port);
    if (eigeneAppPids().length) offen.push(APP_PORT);
    if (offen.length === 0) {
      const fremd = (await portOffen(APP_PORT)) ? ` (Port ${APP_PORT} hält ein fremdes Programm, nicht angefasst)` : "";
      log(`Gestoppt. Ports ${PG_PORT} und ${API_PORT} sind frei, keine App aus diesem Repo auf ${APP_PORT}${fremd}.`);
      return;
    }
    if (i === 19) fail(`Noch belegt: ${offen.join(", ")}. Prozesse: ${offen.map((p) => pidsAufPort(p).join("/")).join(", ")}`);
    await sleep(300);
  }
}

async function cmdDaten() {
  if (!existsSync(SEED_SCRIPT)) {
    fail(
      "scripts/seed-testdaten.ts gibt es noch nicht (Datenskript B2). Die Datenbank ist aufgebaut, " +
        "aber leer. Sobald das Skript da ist: node scripts/testdb.mjs daten",
      3,
    );
  }
  assertTestDb();
  readTestEnv();
  const tsx = path.join(REPO, "node_modules", "tsx", "dist", "cli.mjs");
  if (!existsSync(tsx)) fail("tsx fehlt in node_modules. Im Repo: npm ci");
  log(`Datenskript: npx tsx scripts/seed-testdaten.ts (TESTDB_HOME=${TESTDB_HOME})`);
  const r = spawnSync(process.execPath, [tsx, path.join("scripts", "seed-testdaten.ts")], {
    cwd: REPO,
    stdio: "inherit",
    env: cleanEnv({ TESTDB_HOME, DATABASE_URL: LOCAL_DATABASE_URL, DATA_API_URL: LOCAL_DATA_API_URL }),
  });
  if (r.status !== 0) fail(`Datenskript ist gescheitert (Status ${r.status}).`);
  assertTestDb();
  log("Daten eingespielt.");
}

async function cmdNeu(args) {
  const ohneDaten = args.includes("--ohne-daten");
  const t0 = Date.now();
  if (existsSync(PG_DIR)) {
    // Erst die Identität prüfen, solange der Cluster läuft; dann erst löschen.
    if (await pgLaeuft()) assertTestDb();
    log("Stoppen");
    await cmdStopp();
    const real = realpathSync(PG_DIR);
    const home = realpathSync(TESTDB_HOME);
    const rel = path.relative(home, real);
    if (rel !== "pg" || !existsSync(path.join(real, MARKER_NAME))) {
      fail(`Schutz: ${real} ist nicht TESTDB_HOME/pg oder hat keine Marker-Datei (${MARKER_NAME}). Nichts gelöscht.`);
    }
    log(`Cluster löschen: ${real}`);
    rmSync(real, { recursive: true, force: true });
  }
  await cmdAufbau();
  await cmdStart();
  if (ohneDaten) {
    log(`Neu aufgebaut ohne Daten (--ohne-daten) in ${Math.round((Date.now() - t0) / 1000)} s.`);
    return;
  }
  await cmdDaten();
  log(`Alles frisch in ${Math.round((Date.now() - t0) / 1000)} s.`);
}

async function cmdApp() {
  const env = readTestEnv();
  const next = path.join(REPO, "node_modules", "next", "dist", "bin", "next");
  const tsx = path.join(REPO, "node_modules", "tsx", "dist", "cli.mjs");
  if (!existsSync(next) || !existsSync(tsx)) fail("next oder tsx fehlt in node_modules. Im Repo: npm ci");
  if (!(await portOffen(API_PORT))) fail(`Die Daten-API auf ${API_PORT} läuft nicht. Zuerst: start`);
  if (await portOffen(APP_PORT)) {
    const n = await stopApp();
    await sleep(500);
    if (await portOffen(APP_PORT)) {
      fail(
        `Port ${APP_PORT} ist von einem anderen Programm belegt (PID ${pidsAufPort(APP_PORT).join(", ")}). ` +
          "Ausweichen, z. B. PowerShell: $env:TESTDB_APP_PORT = '3110'; node scripts/testdb.mjs app",
      );
    }
    if (n) info(`Alte App auf ${APP_PORT} beendet.`);
  }
  const appEnv = cleanEnv({ ...env });
  for (const k of APP_ENV_LEER) appEnv[k] = "";
  // Ausdrücklich, falls in .env oder Umgebung etwas anderes stünde.
  appEnv.DATA_API_URL = LOCAL_DATA_API_URL;
  appEnv.DATABASE_URL = LOCAL_DATABASE_URL;
  appEnv.NEXT_PUBLIC_SITE_URL = `http://localhost:${APP_PORT}`;
  appEnv.RESEND_API_KEY = "";

  // Wie npm run dev (predev): pdf.js-Worker nach public kopieren.
  spawnSync(process.execPath, [tsx, path.join("scripts", "copy-pdf-worker.ts")], { cwd: REPO, stdio: "inherit", env: appEnv });

  log(`App: next dev -p ${APP_PORT} gegen ${LOCAL_DATA_API_URL} (Beenden: Strg+C)`);
  info(`http://localhost:${APP_PORT}  ·  Anmelden: node scripts/testdb.mjs anmelden <mail>, dann Code ${LOGIN_CODE}`);
  // -H 127.0.0.1: sonst lauscht next dev auf allen Schnittstellen (auch Tailscale/LAN).
  const child = spawn(process.execPath, [next, "dev", "-p", String(APP_PORT), "-H", HOST], {
    cwd: REPO,
    stdio: "inherit",
    env: appEnv,
  });
  writeFileSync(APP_PID, String(child.pid));
  let aufgeraeumt = false;
  const aufraeumen = async () => {
    if (aufgeraeumt) return;
    aufgeraeumt = true;
    killTree(child.pid);
    await stopApp();
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) {
    process.on(sig, async () => {
      await aufraeumen();
      log("App beendet, Prozessbaum weg.");
      process.exit(0);
    });
  }
  const code = await new Promise((resolve) => child.once("exit", resolve));
  await aufraeumen();
  log(`App beendet (Status ${code}).`);
}

async function cmdAnmelden(args) {
  const raw = args[0];
  if (!raw) fail("Aufruf: node scripts/testdb.mjs anmelden <mail>", 2);
  const email = raw.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(`«${raw}» ist keine gültige Adresse.`, 2);
  assertTestDb();
  const env = readTestEnv();
  const secret = env.ZEUGNIO_AUTH_SECRET;
  // Wie lib/auth/tokens.ts: HMAC-SHA256(secret, purpose \0 value) als Hex; der Code ist an die
  // Adresse gebunden. Der Link-Token ist zufällig und wird nicht ausgegeben.
  const hmac = (purpose, value) => createHmac("sha256", secret).update(`${purpose}\0${value}`).digest("hex");
  const linkHmac = hmac("link", randomBytes(32).toString("base64url"));
  const codeHmac = hmac("code", `${email}\0${LOGIN_CODE}`);
  const r = psqlOrFail(
    {
      sql: `
select exists (select 1 from auth.users where lower(email) = :'mail') as konto;
set role service_role;
select public.auth_request_login(:'mail', :'link', :'code', true) as angelegt;
`,
      vars: { mail: email, link: linkHmac, code: codeHmac },
      args: ["-A", "-t"],
    },
    "auth_request_login",
  );
  const [konto, angelegt] = r.stdout.trim().split(/\r?\n/);
  if (angelegt !== "t") fail("auth_request_login hat keine Anforderung angelegt.");
  log(`Anmeldecode ${LOGIN_CODE} für ${email} angelegt, gültig 15 Minuten.`);
  if (konto !== "t") warn("Zu dieser Adresse gibt es noch kein Konto. Die Registrierung ist offen: beim Einlösen entsteht ein neues, leeres Konto.");
  info(`Browser: http://localhost:${APP_PORT}/login, Adresse eingeben, dann «Code eingeben» mit ${LOGIN_CODE}.`);
}

async function cmdStatus() {
  log(`TESTDB_HOME ${TESTDB_HOME}`);
  const t = tools();
  info(`PostgreSQL-bin ${t.pgBin ?? "(keine vollständige Installation)"}`);
  const pg = t.pgBin && existsSync(PG_DIR) ? await pgLaeuft() : false;
  const api = await postgrestLaeuft();
  const appPids = eigeneAppPids();
  info(`PostgreSQL  ${HOST}:${PG_PORT}  ${existsSync(PG_DIR) ? (pg ? "läuft" : "gestoppt") : "kein Cluster"}`);
  info(`PostgREST   ${LOCAL_DATA_API_URL}  ${api ? `läuft (PID ${api})` : (await portOffen(API_PORT)) ? "Port belegt, aber nicht von uns" : "gestoppt"}`);
  info(`App         http://localhost:${APP_PORT}  ${appPids.length ? `läuft (PID ${appPids.join(", ")})` : "gestoppt"}`);
  if (!pg) return;
  const ident = assertTestDb();
  info(`Verbunden mit ${ident.replace("|", " auf Port ")} als ${APP_USER} (Umgebung ignoriert)`);
  const r = psqlOrFail(
    {
      sql: `
select 'Grösse', pg_size_pretty(pg_database_size(current_database()));
select 'Migrationen', count(*)::text from public.schema_migrations;
select n.nspname || '.' || c.relname,
       (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where c.relkind = 'r' and n.nspname in ('public', 'auth')
   and c.relname <> 'schema_migrations'
 order by 1;
`,
      args: ["-A", "-t", "-F", "\t"],
    },
    "Status-Abfrage",
  );
  const zeilen = r.stdout.trim().split(/\r?\n/).map((l) => l.split("\t"));
  for (const [k, v] of zeilen.slice(0, 2)) info(`${k.padEnd(12)}${v}`);
  const tabellen = zeilen.slice(2).filter(([, v]) => v !== "0");
  info(`Tabellen mit Zeilen: ${tabellen.length === 0 ? "keine (leer)" : ""}`);
  for (const [k, v] of tabellen) info(`  ${k.padEnd(40)} ${v}`);
}

async function cmdPsql(args) {
  assertTestDb();
  const r = spawnSync(
    bin("psql"),
    ["-X", "-h", HOST, "-p", String(PG_PORT), "-U", APP_USER, "-d", DB_NAME, ...args],
    { stdio: "inherit", env: cleanEnv(), cwd: REPO },
  );
  process.exitCode = r.status ?? 1;
}

async function cmdTests() {
  assertTestDb();
  const dateien = [
    ...readdirSync(path.join(REPO, "scripts"))
      .filter((n) => /^test-.*\.sql$/.test(n))
      .sort()
      .map((n) => `scripts/${n}`),
    "supabase/903_nine_verify.sql",
    "supabase/907_auth_eigen_verify.sql",
    "supabase/912_auswertung_verify.sql",
  ];
  let fehler = 0;
  for (const f of dateien) {
    const r = psql({ file: f, quiet: true });
    const logFile = path.join(RUN_DIR, `test-${path.basename(f)}.log`);
    writeFileSync(logFile, `${r.stdout}\n${r.stderr}`);
    const letzte = r.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? "";
    if (r.ok) info(`ok      ${f.padEnd(40)} ${letzte.slice(0, 80)}`);
    else {
      fehler++;
      info(`FEHLER  ${f.padEnd(40)} ${r.stderr.trim().split(/\r?\n/).slice(-1)[0]?.slice(0, 160)}`);
    }
  }
  info(`Protokolle: ${RUN_DIR}${path.sep}test-*.log`);
  if (fehler) fail(`${fehler} von ${dateien.length} Prüfungen gescheitert.`);
  log(`Alle ${dateien.length} Prüfungen grün.`);
}

// --- Hauptprogramm ------------------------------------------------------------------------
const BEFEHLE = {
  pruefen: cmdPruefen,
  aufbau: cmdAufbau,
  start: cmdStart,
  stopp: cmdStopp,
  daten: cmdDaten,
  neu: cmdNeu,
  app: cmdApp,
  anmelden: cmdAnmelden,
  status: cmdStatus,
  psql: cmdPsql,
  tests: cmdTests,
};

const [befehl, ...rest] = process.argv.slice(2);
if (!befehl || !(befehl in BEFEHLE)) {
  console.log(
    "Aufruf: node scripts/testdb.mjs <befehl>\n" +
      "  pruefen | aufbau | start | stopp | daten | neu [--ohne-daten] | app | anmelden <mail> | status | psql | tests\n" +
      `Ordner: ${TESTDB_HOME} (TESTDB_HOME). Nur künstliche Daten, nur ${HOST}:${PG_PORT}/${DB_NAME}.`,
  );
  process.exit(befehl ? 2 : 0);
}

try {
  if (existsSync(TESTDB_HOME) && !statSync(TESTDB_HOME).isDirectory()) fail(`${TESTDB_HOME} ist kein Ordner.`);
  await BEFEHLE[befehl](rest);
} catch (e) {
  if (e instanceof Abbruch) {
    console.error(`[testdb] Abbruch: ${e.message}`);
    process.exit(e.code);
  }
  throw e;
}
