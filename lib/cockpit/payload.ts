/**
 * zeugnio – Antwort von /internal/metrics (Vertrag Fassung 1 des Produkt-Cockpits)
 * ----------------------------------------------------------------------------
 * Hinaus gehen nur Zahlen, Tage und feste Namen. Zwei Schranken sorgen dafür:
 * `buildPayload` nimmt von der Datenbank nur genau die erwarteten Schlüssel an,
 * und `assertCountsOnly` prüft die fertige Antwort noch einmal gegen die feste
 * Liste. Eine Fehlermeldung nennt nur die Stelle, nie einen Wert und nie einen
 * unbekannten Schlüssel (das könnte eine Mailadresse sein).
 *
 * Ohne Server-Abhängigkeiten, damit `npm run test:cockpit` das Modul laden kann.
 */

const ENVS = ["production", "test", "development"] as const;

export type CockpitEnv = (typeof ENVS)[number];
export type CockpitChecks = { schriften: boolean; umgebung: boolean; signatur: boolean };

/** Schlüssel aus public.cockpit_kennzahlen() → Anzeigename im Cockpit. */
export const EXTRA_NAMES = {
  organisationen: "Organisationen",
  firmen: "Firmen",
  entwurf: "Zeugnisse im Entwurf",
  bei_vorgesetzten: "Zeugnisse bei Vorgesetzten",
  bewertung_eingegangen: "Bewertung eingegangen",
  widerrufen: "Widerrufene Zeugnisse",
  einladungen: "Einladungen an Vorgesetzte",
  einladungen_abgegeben: "Einladungen abgegeben",
  echtheitspruefungen: "Echtheitsprüfungen",
  aktive_konten_7_tage: "aktive Konten 7 Tage",
} as const;

const COUNT_KEYS = ["items", "accounts", "logins"] as const;
const CHECK_KEYS = ["schriften", "umgebung", "signatur"] as const;
const EXTRA_KEYS = Object.keys(EXTRA_NAMES) as (keyof typeof EXTRA_NAMES)[];
const EXTRA_LABELS: string[] = Object.values(EXTRA_NAMES);

type CountKey = (typeof COUNT_KEYS)[number];
type DailySeries = [string, number][];

export type CockpitPayload = {
  schema: 1;
  product: "zeugnio";
  env: CockpitEnv;
  generatedAt: string;
  version: { commit: string | null; startedAt: string };
  health: { db: boolean; checks: CockpitChecks };
  labels: { items: "Zeugnisse" };
  counters: Record<CountKey, number>;
  daily: Record<CountKey, DailySeries>;
  extras: Record<string, number>;
};

export function resolveEnv(env: Record<string, string | undefined>): CockpitEnv {
  const set = ENVS.find((name) => name === env.COCKPIT_ENV);
  if (set) return set;
  return env.NODE_ENV === "production" ? "production" : "development";
}

/* ---------------------------------------------------------------- Bausteine */

type Reject = (where: string) => never;

function rejectWith(code: string): Reject {
  return (where) => {
    throw Object.assign(new Error(`cockpit: unexpected ${where}`), { code });
  };
}

/** Ein Objekt mit genau diesen Schlüsseln, keinem mehr und keinem weniger. */
function exactKeys(value: unknown, keys: readonly string[], where: string, reject: Reject): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) reject(where);
  const own = Object.keys(value as object);
  if (own.length !== keys.length || !keys.every((key) => own.includes(key))) reject(`keys in ${where}`);
  return value as Record<string, unknown>;
}

function count(value: unknown, where: string, reject: Reject): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) reject(where);
  return value as number;
}

/** 'YYYY-MM-DD', Jahre 2000 bis 2099, ein Tag, den es im Kalender gibt. */
function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^20\d\d-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

function series(value: unknown, where: string, reject: Reject): DailySeries {
  if (!Array.isArray(value)) reject(where);
  return (value as unknown[]).map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2 || !isCalendarDay(pair[0])) reject(where);
    const [day, n] = pair as [string, unknown];
    return [day, count(n, where, reject)];
  });
}

function counts(value: unknown, where: string, reject: Reject): Record<CountKey, number> {
  const source = exactKeys(value, COUNT_KEYS, where, reject);
  return {
    items: count(source.items, where, reject),
    accounts: count(source.accounts, where, reject),
    logins: count(source.logins, where, reject),
  };
}

function dailyCounts(value: unknown, where: string, reject: Reject): Record<CountKey, DailySeries> {
  const source = exactKeys(value, COUNT_KEYS, where, reject);
  return {
    items: series(source.items, where, reject),
    accounts: series(source.accounts, where, reject),
    logins: series(source.logins, where, reject),
  };
}

/* ---------------------------------------------------------------- Antwort */

export function buildPayload(input: {
  kennzahlen: unknown;
  now: Date;
  env: CockpitEnv;
  version: { commit: string | null; startedAt: string };
  checks: CockpitChecks;
}): CockpitPayload {
  const reject = rejectWith("COCKPIT_SHAPE");
  const data = exactKeys(input.kennzahlen, ["counters", "daily", "extras"], "kennzahlen", reject);
  const extras = exactKeys(data.extras, EXTRA_KEYS, "extras", reject);

  return {
    schema: 1,
    product: "zeugnio",
    env: input.env,
    generatedAt: input.now.toISOString(),
    version: input.version,
    // Ohne Datenbank gibt es keine Antwort, darum ist db hier immer wahr.
    health: { db: true, checks: input.checks },
    labels: { items: "Zeugnisse" },
    counters: counts(data.counters, "counters", reject),
    daily: dailyCounts(data.daily, "daily", reject),
    extras: Object.fromEntries(EXTRA_KEYS.map((key) => [EXTRA_NAMES[key], count(extras[key], "extras", reject)])),
  };
}

/** Dieselbe Form wie Date.prototype.toISOString(), Jahre 2000 bis 2099. */
function isIsoTime(value: unknown): boolean {
  return (
    typeof value === "string" &&
    /^20\d\d-/.test(value) &&
    !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

/** Die letzte Schranke, bevor Daten das Produkt verlassen. */
export function assertCountsOnly(payload: unknown): CockpitPayload {
  const reject = rejectWith("COCKPIT_ALLOWLIST");
  const top = exactKeys(
    payload,
    ["schema", "product", "env", "generatedAt", "version", "health", "labels", "counters", "daily", "extras"],
    "payload",
    reject,
  );
  if (top.schema !== 1) reject("schema");
  if (top.product !== "zeugnio") reject("product");
  if (!ENVS.some((name) => name === top.env)) reject("env");
  if (!isIsoTime(top.generatedAt)) reject("generatedAt");

  const version = exactKeys(top.version, ["commit", "startedAt"], "version", reject);
  const { commit } = version;
  if (commit !== null && !(typeof commit === "string" && /^[0-9a-f]{7,40}$/.test(commit))) reject("version.commit");
  if (!isIsoTime(version.startedAt)) reject("version.startedAt");

  const health = exactKeys(top.health, ["db", "checks"], "health", reject);
  if (typeof health.db !== "boolean") reject("health.db");
  const checks = exactKeys(health.checks, CHECK_KEYS, "health.checks", reject);
  if (!CHECK_KEYS.every((key) => typeof checks[key] === "boolean")) reject("health.checks");

  if (exactKeys(top.labels, ["items"], "labels", reject).items !== "Zeugnisse") reject("labels.items");

  counts(top.counters, "counters", reject);
  dailyCounts(top.daily, "daily", reject);
  const extras = exactKeys(top.extras, EXTRA_LABELS, "extras", reject);
  for (const label of EXTRA_LABELS) count(extras[label], "extras", reject);

  return payload as CockpitPayload;
}

/* ---------------------------------------------------------------- Zwischenspeicher */

/**
 * Hält eine gute Antwort `ttlMs` lang und teilt eine laufende Runde mit allen
 * Wartenden. Eine gescheiterte Runde speichert nichts, und ein abgelaufener
 * Wert wird nie ausgeliefert.
 */
export function createSnapshot<T>({
  collect,
  ttlMs = 30000,
  now = Date.now,
}: {
  collect: () => Promise<T>;
  ttlMs?: number;
  now?: () => number;
}): () => Promise<T> {
  let stored: { value: T; at: number } | null = null;
  let inFlight: Promise<T> | null = null;
  return function snapshot() {
    // Gilt nur bei einem Alter zwischen 0 und ttlMs: Springt die Uhr zurück,
    // ist das Alter negativ und der Wert abgelaufen.
    const age = stored ? now() - stored.at : -1;
    if (stored && age >= 0 && age <= ttlMs) return Promise.resolve(stored.value);
    if (inFlight) return inFlight;
    inFlight = (async () => collect())().then(
      (value) => {
        stored = { value, at: now() };
        inFlight = null;
        return value;
      },
      (error: unknown) => {
        stored = null;
        inFlight = null;
        throw error;
      },
    );
    return inFlight;
  };
}
