/**
 * Tests für die eigene Anmeldung (Cutover B) — lib/auth/*.
 *
 * Ausführen:
 *   npm run test:auth   (läuft auch im prebuild mit)
 *
 * Geprüft wird alles, was ohne Datenbank geht. Das Verhalten in der Datenbank
 * (Link zweimal einlösen, fünf Fehlversuche, abgelaufene Anforderung, Rechte)
 * prüft supabase/907_auth_eigen_verify.sql (`npm run test:auth-db` gegen eine
 * Wegwerf-Datenbank mit 900–906, für den heutigen Stand dazu 910 mit
 * `-v ausfuehren=1`; 907 erkennt den Stand an auth.session_ttl()).
 *
 * Zum Vergleich in konstanter Zeit (timingSafeEqual): Die Anwendung vergleicht
 * Codes und Tokens nicht selbst. Sie schickt HMAC-Werte an die Datenbank, und
 * dort wird HMAC gegen HMAC verglichen. Ein Zeitunterschied verriete nur etwas
 * über einen HMAC-Wert, aus dem sich ohne Geheimnis kein Code zurückrechnen
 * lässt. Darum gibt es hier keinen eigenen Vergleich, den man testen müsste;
 * geprüft wird stattdessen, dass nie ein Klartext die Anwendung Richtung
 * Datenbank verlässt.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

import {
  ANFORDERN_AUSGELASTET,
  ANFORDERN_OK,
  ANFORDERN_ZU_VIELE,
  handleAnfordern,
  type AnfordernDeps,
} from "../lib/auth/anfordern";
import {
  authSecret,
  LOGIN_MAX_TRIES,
  LOGIN_TTL_MINUTES,
  RATE_LIMITS,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  siteOrigin,
} from "../lib/auth/config";
import { clearedSessionCookie, sessionCookie } from "../lib/auth/cookie";
import { allowedOrigins, isAllowedOrigin } from "../lib/auth/origin";
import { sanitizeNext } from "../lib/auth/sanitize-next";
import {
  codeHmac,
  hmac,
  isCodeShape,
  isTokenShape,
  maskEmail,
  needsSwitchConfirm,
  newCode,
  newToken,
  normalizeEmail,
  SWITCH_CONFIRM_VALUE,
} from "../lib/auth/tokens";
import { hasBearerSecret, secretEquals } from "../lib/secret-compare";
import { ensureSaved, isSessionExpired, SESSION_EXPIRED_MESSAGE } from "../lib/http/save-response";

let passed = 0;
let failed = 0;

function ok(name: string, condition: boolean, detail = "") {
  if (condition) {
    console.log(`  ✓ ${name}`);
    passed++;
  } else {
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
    failed++;
  }
}

function eq(name: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(name, a === e, `erwartet ${e}, war ${a}`);
}

function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

const SECRET = "test-geheimnis-".padEnd(48, "x");
const OTHER = "anderes-geheimnis-".padEnd(48, "y");

async function main() {
  // ------------------------------------------------------------------------
  console.log("\nHMAC");
  const token = newToken();
  const h1 = hmac(SECRET, "link", token);
  eq("deterministisch", hmac(SECRET, "link", token), h1);
  ok("hängt vom Geheimnis ab", hmac(OTHER, "link", token) !== h1);
  ok("hängt vom Zweck ab (Link ≠ Sitzung)", hmac(SECRET, "session", token) !== h1);
  ok("64 Hex-Zeichen", /^[0-9a-f]{64}$/.test(h1));
  ok("Klartext steckt nicht im HMAC", !h1.includes(token));
  ok("ohne Geheimnis: Fehler statt einfacher Hash", throws(() => hmac("", "link", token)));
  const c = "004711";
  ok("Code-HMAC an die Adresse gebunden", codeHmac(SECRET, "a@firma.ch", c) !== codeHmac(SECRET, "b@firma.ch", c));
  eq(
    "Code-HMAC: Gross-/Kleinschreibung der Adresse egal",
    codeHmac(SECRET, " Anna@Firma.CH ", c),
    codeHmac(SECRET, "anna@firma.ch", c),
  );
  ok("Code-HMAC enthält den Code nicht", !codeHmac(SECRET, "a@firma.ch", c).includes(c));

  // ------------------------------------------------------------------------
  console.log("\nZufallswerte");
  let allSix = true;
  let leadingZero = false;
  const seen = new Set<string>();
  for (let i = 0; i < 20000; i++) {
    const code = newCode();
    if (!/^\d{6}$/.test(code)) allSix = false;
    if (code.startsWith("0")) leadingZero = true;
    seen.add(code);
  }
  ok("Code hat immer genau 6 Ziffern", allSix);
  ok("führende Nullen kommen vor (gleichverteilt, nicht abgeschnitten)", leadingZero);
  ok("Codes streuen (> 19 000 verschiedene aus 20 000)", seen.size > 19000, `${seen.size}`);
  ok("Token hat 43 Zeichen base64url", isTokenShape(newToken()));
  ok("zwei Tokens sind verschieden", newToken() !== newToken());
  ok("isTokenShape lehnt Fremdes ab", !isTokenShape("abc") && !isTokenShape(`${"a".repeat(42)}=`) && !isTokenShape(undefined));
  ok("isCodeShape lehnt 5 und 7 Stellen ab", !isCodeShape("12345") && !isCodeShape("1234567") && isCodeShape("000000"));
  eq("Adresse normalisiert", normalizeEmail("  Anna.Muster@Firma.CH "), "anna.muster@firma.ch");

  // ------------------------------------------------------------------------
  console.log("\nCookie");
  const spec = sessionCookie(token);
  ok("Name mit Präfix __Host-", spec.name.startsWith("__Host-") && spec.name === SESSION_COOKIE);
  ok("HttpOnly", spec.options.httpOnly === true);
  ok("Secure", spec.options.secure === true);
  eq("SameSite=Lax", spec.options.sameSite, "lax");
  eq("Path=/", spec.options.path, "/");
  ok("kein Domain-Attribut (Pflicht für __Host-)", !("domain" in spec.options));
  eq("Max-Age 14 Tage (910)", spec.options.maxAge, 14 * 24 * 60 * 60);
  eq("Löschen: Max-Age 0, leerer Wert", [clearedSessionCookie().options.maxAge, clearedSessionCookie().value], [0, ""]);

  const res = NextResponse.json({ ok: true });
  res.cookies.set(spec.name, spec.value, spec.options);
  const header = res.headers.get("set-cookie") ?? "";
  ok("Set-Cookie trägt HttpOnly", /;\s*HttpOnly/i.test(header), header);
  ok("Set-Cookie trägt Secure", /;\s*Secure/i.test(header), header);
  ok("Set-Cookie trägt SameSite=Lax", /;\s*SameSite=Lax/i.test(header), header);
  ok("Set-Cookie trägt Path=/", /;\s*Path=\//i.test(header), header);
  ok("Set-Cookie ohne Domain", !/;\s*Domain=/i.test(header), header);

  // ------------------------------------------------------------------------
  console.log("\nAnfordern: gleiche Antwort für jede Adresse");
  const KNOWN = "bekannt@firma.ch";

  function deps(over: Partial<AnfordernDeps> = {}) {
    const stored: { email: string; linkHmac: string; codeHmac: string }[] = [];
    const scheduled: (() => Promise<void>)[] = [];
    const mails: { to: string; linkUrl: string; code: string }[] = [];
    const d: AnfordernDeps = {
      secret: SECRET,
      signupOpen: false,
      siteOrigin: "https://zeugnio.ch",
      clientIp: "203.0.113.7",
      rateLimit: async () => true,
      onGlobalLimit: () => {},
      // Wie auth_request_login: bei geschlossener Registrierung nur bekannte Adressen.
      storeRequest: async (input) => {
        if (!input.signupOpen && input.email !== KNOWN) return false;
        stored.push(input);
        return true;
      },
      sendLoginMail: async (mail) => {
        mails.push(mail);
      },
      schedule: (task) => {
        scheduled.push(task);
      },
      ...over,
    };
    return { d, stored, scheduled, mails };
  }

  const known = deps();
  const unknown = deps();
  const rKnown = await handleAnfordern({ email: "Bekannt@Firma.ch", next: "/app/dashboard" }, known.d);
  const rUnknown = await handleAnfordern({ email: "unbekannt@firma.ch", next: "/app/dashboard" }, unknown.d);
  eq("Status gleich", rKnown.status, rUnknown.status);
  eq("Rumpf gleich", rKnown.body, rUnknown.body);
  eq("Rumpf ist die eine OK-Antwort", rKnown.body, ANFORDERN_OK.body);
  ok("Mail erst nach der Antwort (geplant, nicht abgewartet)", known.scheduled.length === 1 && known.mails.length === 0);
  ok("unbekannte Adresse: keine Mail geplant", unknown.scheduled.length === 0);

  await known.scheduled[0]();
  const mail = known.mails[0];
  ok("Mail geht an die normalisierte Adresse", mail?.to === KNOWN);
  ok("Link zeigt auf die feste Adresse, nicht auf die Anfrage", mail?.linkUrl.startsWith("https://zeugnio.ch/auth/link?t="));
  const linkToken = new URL(mail.linkUrl).searchParams.get("t") ?? "";
  ok("Link-Token hat Token-Form", isTokenShape(linkToken));
  eq("next reist im Link mit", new URL(mail.linkUrl).searchParams.get("next"), "/app/dashboard");
  const row = known.stored[0];
  ok("gespeichert wird der HMAC des Links", row.linkHmac === hmac(SECRET, "link", linkToken));
  ok("gespeichert wird der HMAC des Codes", row.codeHmac === codeHmac(SECRET, KNOWN, mail.code));
  ok(
    "kein Klartext von Link oder Code Richtung Datenbank",
    !JSON.stringify(row).includes(linkToken) && !JSON.stringify(row).includes(mail.code),
  );

  const openKnown = deps({ signupOpen: true });
  const openUnknown = deps({ signupOpen: true });
  const oK = await handleAnfordern({ email: KNOWN, next: "" }, openKnown.d);
  const oU = await handleAnfordern({ email: "neu@firma.ch", next: "" }, openUnknown.d);
  eq("offene Registrierung: Antwort ebenfalls gleich", [oK.status, oK.body], [oU.status, oU.body]);
  ok("offene Registrierung: auch neue Adresse bekommt Mail", openUnknown.scheduled.length === 1);

  const limited = deps({ rateLimit: async (_key, kind) => kind !== "adresse" });
  const rLimited = await handleAnfordern({ email: KNOWN, next: "" }, limited.d);
  eq("Ratenbegrenzung pro Adresse: 429", rLimited.status, 429);
  ok("Ratenbegrenzung: nichts gespeichert, keine Mail", limited.stored.length === 0 && limited.scheduled.length === 0);
  const keys: string[] = [];
  await handleAnfordern({ email: KNOWN, next: "" }, deps({ rateLimit: async (key) => (keys.push(key), true) }).d);
  ok("Zähler-Schlüssel ohne Adresse im Klartext", keys.length === 4 && keys.every((k) => !k.includes("firma.ch")), keys.join(" | "));
  ok("Zähler-Schlüssel pro IP nutzt die übergebene IP", keys.some((k) => k === "auth:anfordern:ip:203.0.113.7"));
  eq("ungültige Adresse: 400", (await handleAnfordern({ email: "kein-at", next: "" }, deps().d)).status, 400);

  // Aussperren über eine fremde Adresse (Review PR #91): Wer von einer IP aus
  // schon über dem Limit ist, darf den Zähler der Adresse nicht weiter füllen.
  const kinds: string[] = [];
  const ipLimited = deps({ rateLimit: async (_key, kind) => (kinds.push(kind), kind !== "ip") });
  const rIp = await handleAnfordern({ email: KNOWN, next: "" }, ipLimited.d);
  eq("Ratenbegrenzung pro IP: 429", rIp.status, 429);
  eq("IP über dem Limit: Zähler der Adresse unberührt", kinds, ["ip"]);
  ok("Ratenbegrenzung pro IP: nichts gespeichert, keine Mail", ipLimited.stored.length === 0 && ipLimited.scheduled.length === 0);
  eq("429-Text gleich für IP und Adresse (verrät nichts)", [rIp.body, rLimited.body], [{ error: ANFORDERN_ZU_VIELE }, { error: ANFORDERN_ZU_VIELE }]);
  ok("429-Text sagt, dass erhaltene Mails gültig bleiben", ANFORDERN_ZU_VIELE.includes(`${LOGIN_TTL_MINUTES} Minuten gültig`));

  // ------------------------------------------------------------------------
  console.log("\nAnfordern: IPv6 zählt pro /64 (M5)");
  const v6Keys: string[] = [];
  const v6 = (ip: string) =>
    handleAnfordern(
      { email: KNOWN, next: "" },
      deps({ clientIp: ip, rateLimit: async (key, kind) => (kind === "ip" && v6Keys.push(key), true) }).d,
    );
  await v6("2001:db8:1:2::1");
  await v6("2001:db8:1:2:ffff:eeee:dddd:cccc");
  await v6("::ffff:203.0.113.7");
  eq("zwei Adressen im selben /64: ein Zähler", v6Keys[0], v6Keys[1]);
  eq("Zähler-Schlüssel für IPv6 ist das /64", v6Keys[0], "auth:anfordern:ip:2001:db8:1:2::/64");
  eq("IPv4 in IPv6-Form zählt wie die IPv4-Adresse", v6Keys[2], "auth:anfordern:ip:203.0.113.7");

  // ------------------------------------------------------------------------
  console.log("\nAnfordern: globale Obergrenze für Anmelde-Mails (M5)");
  function globalVoll(voll: "global-stunde" | "global-tag" | "keiner") {
    const kinds: string[] = [];
    const warnungen: string[] = [];
    const dd = deps({
      signupOpen: true,
      rateLimit: async (_key, kind) => (kinds.push(kind), kind !== voll),
      onGlobalLimit: (fenster) => warnungen.push(fenster),
    });
    return { ...dd, kinds, warnungen };
  }
  const stundeVoll = globalVoll("global-stunde");
  const rStunde = await handleAnfordern({ email: KNOWN, next: "" }, stundeVoll.d);
  eq("Stunde voll: 503", rStunde.status, 503);
  eq("Stunde voll: neutraler Text", rStunde.body, { error: ANFORDERN_AUSGELASTET });
  ok("Stunde voll: nichts gespeichert, keine Mail", stundeVoll.stored.length === 0 && stundeVoll.scheduled.length === 0);
  eq("Stunde voll: Tageszähler unberührt", stundeVoll.kinds, ["ip", "adresse", "global-stunde"]);
  eq("Stunde voll: Warnung fürs Log", stundeVoll.warnungen, ["stunde"]);

  const tagVoll = globalVoll("global-tag");
  const rTag = await handleAnfordern({ email: "neu@firma.ch", next: "" }, tagVoll.d);
  eq("Tag voll: 503", rTag.status, 503);
  ok("Tag voll: nichts gespeichert, keine Mail", tagVoll.stored.length === 0 && tagVoll.scheduled.length === 0);
  eq("Tag voll: Warnung fürs Log", tagVoll.warnungen, ["tag"]);

  const vollKnown = globalVoll("global-stunde");
  const vollUnknown = globalVoll("global-stunde");
  vollKnown.d.signupOpen = false;
  vollUnknown.d.signupOpen = false;
  const gK = await handleAnfordern({ email: KNOWN, next: "" }, vollKnown.d);
  const gU = await handleAnfordern({ email: "unbekannt@firma.ch", next: "" }, vollUnknown.d);
  eq("Obergrenze: Antwort gleich für bekannte und unbekannte Adresse", [gK.status, gK.body], [gU.status, gU.body]);
  eq(
    "Obergrenze: auch der Zählweg ist gleich (keine Zeitdifferenz)",
    vollKnown.kinds,
    vollUnknown.kinds,
  );
  ok("Obergrenze: Text sagt, dass erhaltene Mails gültig bleiben", ANFORDERN_AUSGELASTET.includes(`${LOGIN_TTL_MINUTES} Minuten gültig`));

  const unterGrenze = globalVoll("keiner");
  await handleAnfordern({ email: KNOWN, next: "" }, unterGrenze.d);
  eq("unter der Grenze: alle vier Zähler in fester Reihenfolge", unterGrenze.kinds, ["ip", "adresse", "global-stunde", "global-tag"]);
  ok("unter der Grenze: Mail geplant, keine Warnung", unterGrenze.scheduled.length === 1 && unterGrenze.warnungen.length === 0);
  ok(
    "Pilotbetrieb stösst nicht an (mind. 30/h und 80/Tag, Tag > Stunde)",
    RATE_LIMITS.anfordernGlobalProStunde.limit >= 30 &&
      RATE_LIMITS.anfordernGlobalProTag.limit >= 80 &&
      RATE_LIMITS.anfordernGlobalProTag.limit > RATE_LIMITS.anfordernGlobalProStunde.limit &&
      RATE_LIMITS.anfordernGlobalProTag.windowMs === 24 * 60 * 60 * 1000,
  );

  // ------------------------------------------------------------------------
  console.log("\nAdresse auf /auth/link (Login-CSRF)");
  eq("lange Adresse: drei vorne, eins hinten, ganze Domain", maskEmail("anna.muster@firma.ch"), "ann•••r@firma.ch");
  ok(
    "ähnliche Adressen unterscheidbar (anna.muster / andrea.meier)",
    maskEmail("anna.muster@firma.ch") !== maskEmail("andrea.meier@firma.ch"),
  );
  eq("fünf Zeichen: drei vorne, eins hinten", maskEmail("abcde@firma.ch"), "abc•••e@firma.ch");
  eq("vier Zeichen: zwei vorne, eins hinten", maskEmail("abcd@firma.ch"), "ab•••d@firma.ch");
  eq("drei Zeichen: erstes und letztes", maskEmail("abc@firma.ch"), "a•••c@firma.ch");
  eq("zwei Zeichen: nur das erste", maskEmail("ab@firma.ch"), "a•••@firma.ch");
  eq("ein Zeichen vor dem @", maskEmail("a@firma.ch"), "a•••@firma.ch");
  ok("Lokalteil nie ganz sichtbar", !maskEmail("anna.muster@firma.ch").includes("anna.muster"));
  ok(
    "ab zwei Zeichen immer mindestens eines verdeckt",
    ["ab", "abc", "abcd", "abcde", "abcdefghij"].every((l) => {
      const shown = maskEmail(`${l}@x.ch`).split("@")[0].replace("•••", "");
      return shown.length < l.length;
    }),
  );
  eq("ohne @: nichts sichtbar", maskEmail("kaputt"), "•••");

  console.log("\nKontowechsel über einen Anmeldelink");
  ok("nicht angemeldet: keine Rückfrage", !needsSwitchConfirm(null, "anna@firma.ch"));
  ok("gleiches Konto: keine Rückfrage", !needsSwitchConfirm({ email: "anna@firma.ch" }, "anna@firma.ch"));
  ok("gleiches Konto, andere Schreibweise: keine Rückfrage", !needsSwitchConfirm({ email: " Anna@Firma.CH" }, "anna@firma.ch"));
  ok("anderes Konto: Rückfrage", needsSwitchConfirm({ email: "anna@firma.ch" }, "fremd@firma.ch"));
  ok("Sitzung ohne Adresse: Rückfrage (lieber einmal zu viel)", needsSwitchConfirm({ email: undefined }, "anna@firma.ch"));
  const linkRoute = readFileSync(path.join(__dirname, "..", "app", "api", "auth", "link", "route.ts"), "utf8");
  const linkPage = readFileSync(path.join(__dirname, "..", "app", "auth", "link", "page.tsx"), "utf8");
  ok(
    "POST /api/auth/link prüft den Wechsel vor dem Einlösen",
    linkRoute.includes("needsSwitchConfirm(") &&
      linkRoute.indexOf("needsSwitchConfirm(") < linkRoute.indexOf("redeemLink({") &&
      linkRoute.includes('form?.get("bestaetigt") !== SWITCH_CONFIRM_VALUE'),
  );
  ok(
    "/auth/link zeigt beim Wechsel ein Pflicht-Häkchen mit demselben Wert",
    linkPage.includes('name="bestaetigt"') && linkPage.includes("value={SWITCH_CONFIRM_VALUE}") && /\brequired\b/.test(linkPage),
  );
  eq("Bestätigungswert", SWITCH_CONFIRM_VALUE, "ja");
  // Unter «no-referrer» schickt der Browser beim Formular-POST `Origin: null`, und
  // rejectForeignOrigin lehnt ab: Die Anmeldung per Link wäre tot. «strict-origin»
  // gibt nur die Adresse ohne Pfad und Token weiter.
  const nextConfig = readFileSync(path.join(__dirname, "..", "next.config.mjs"), "utf8");
  const linkBlock = nextConfig.slice(nextConfig.indexOf('source: "/auth/link"'), nextConfig.indexOf('source: "/auth/link"') + 200);
  ok(
    "/auth/link: Referrer-Policy strict-origin (Kopf und Metadaten), nie no-referrer",
    linkBlock.includes('value: "strict-origin"') &&
      linkPage.includes('referrer: "strict-origin"') &&
      !linkPage.includes('referrer: "no-referrer"'),
  );
  ok("Formular-POST mit Origin null bleibt abgelehnt", !isAllowedOrigin("null", ["https://zeugnio.ch"]));
  // Team-Einladung und Anmeldeseite tragen den Token im Pfad bzw. in ?next=.
  // Gleiche Regel wie /auth/link, damit er nicht als Referer im nginx-Log landet.
  const loginPage = readFileSync(path.join(__dirname, "..", "app", "login", "page.tsx"), "utf8");
  const teamInvitePage = readFileSync(
    path.join(__dirname, "..", "app", "(public)", "app", "einladung", "[token]", "page.tsx"),
    "utf8",
  );
  for (const [source, page] of [
    ["/app/einladung/:path*", teamInvitePage],
    ["/login", loginPage],
  ] as const) {
    const at = nextConfig.indexOf(`source: "${source}"`);
    const block = at >= 0 ? nextConfig.slice(at, at + 200) : "";
    ok(
      `${source}: Referrer-Policy strict-origin (Kopf und Metadaten)`,
      block.includes('value: "strict-origin"') && /referrer: "strict-origin"/.test(page),
    );
  }

  // ------------------------------------------------------------------------
  console.log("\nTageslimit für eingetippte Codes (T3)");
  ok(
    "höchstens 10 Codes pro Adresse und Tag",
    RATE_LIMITS.codeProAdresseProTag.limit === 10 && RATE_LIMITS.codeProAdresseProTag.windowMs === 24 * 60 * 60 * 1000,
  );
  ok(
    "Tageslimit liegt unter dem, was die Stundenlimits schon in einer Stunde erlauben",
    RATE_LIMITS.codeProAdresseProTag.limit < RATE_LIMITS.anfordernProAdresse.limit * LOGIN_MAX_TRIES,
  );
  const codeRoute = readFileSync(path.join(__dirname, "..", "app", "api", "auth", "code", "route.ts"), "utf8");
  ok(
    "POST /api/auth/code zählt vor dem Einlösen, mit der Adresse nur als HMAC",
    codeRoute.includes("RATE_LIMITS.codeProAdresseProTag") &&
      codeRoute.includes('hmac(secret, "ratelimit", email)') &&
      codeRoute.indexOf("codeProAdresseProTag") < codeRoute.indexOf("redeemCode({"),
  );
  ok("Link-Weg zählt nicht ins Code-Tageslimit", !linkRoute.includes("codeProAdresseProTag"));

  // ------------------------------------------------------------------------
  console.log("\nGeheimnisse zeitkonstant vergleichen (CRON_SECRET, /api/health)");
  ok("gleiche Werte passen", secretEquals("abc-123", "abc-123"));
  ok("anderer Wert passt nicht", !secretEquals("abc-124", "abc-123"));
  ok("Präfix passt nicht", !secretEquals("abc", "abc-123") && !secretEquals("abc-1234", "abc-123"));
  ok("leeres Geheimnis passt nie", !secretEquals("", "") && !secretEquals("x", ""));
  ok("fehlende Werte passen nie", !secretEquals(null, "a") && !secretEquals("a", undefined));
  const CRON = "c".repeat(40);
  ok("Bearer mit richtigem Geheimnis", hasBearerSecret(`Bearer ${CRON}`, CRON));
  ok("Geheimnis mit Leerzeichen aus der .env", hasBearerSecret(`Bearer ${CRON}`, ` ${CRON} `));
  ok("ohne Bearer-Präfix abgelehnt", !hasBearerSecret(CRON, CRON));
  ok("falsches Geheimnis abgelehnt", !hasBearerSecret(`Bearer ${"d".repeat(40)}`, CRON));
  ok("fehlender Kopf abgelehnt", !hasBearerSecret(null, CRON));
  ok("nicht gesetztes Geheimnis: alles abgelehnt", !hasBearerSecret("Bearer ", "") && !hasBearerSecret("Bearer undefined", undefined) && !hasBearerSecret("Bearer ", "   "));
  const cronRoute = readFileSync(path.join(__dirname, "..", "app", "api", "cron", "pii-cleanup", "route.ts"), "utf8");
  const healthRoute = readFileSync(path.join(__dirname, "..", "app", "api", "health", "route.ts"), "utf8");
  ok("Cron-Route vergleicht zeitkonstant, nicht mit !==", cronRoute.includes("hasBearerSecret(") && !/authorization"\)\s*!==/.test(cronRoute));
  ok(
    "/api/health: öffentlich nur { ok }, Befunde nur mit CRON_SECRET",
    healthRoute.includes("hasBearerSecret(") && healthRoute.includes("details ? { ok, ...body } : { ok }"),
  );

  // ------------------------------------------------------------------------
  console.log("\nHerkunft (Origin)");
  const allowedProd = allowedOrigins({ siteOrigin: "https://zeugnio.ch", requestOrigin: "http://localhost:3010", production: true });
  ok("eigene Adresse erlaubt", isAllowedOrigin("https://zeugnio.ch", allowedProd));
  ok("fremde Adresse abgelehnt", !isAllowedOrigin("https://boese.example", allowedProd));
  ok("fehlender Origin abgelehnt", !isAllowedOrigin(null, allowedProd) && !isAllowedOrigin(undefined, allowedProd));
  ok("Origin «null» abgelehnt", !isAllowedOrigin("null", allowedProd));
  ok("Subdomain abgelehnt", !isAllowedOrigin("https://test.zeugnio.ch", allowedProd));
  ok("http statt https abgelehnt", !isAllowedOrigin("http://zeugnio.ch", allowedProd));
  ok("Origin mit Pfad abgelehnt", !isAllowedOrigin("https://zeugnio.ch/x", allowedProd));
  ok("Produktion: Herkunft der Anfrage zählt nicht", !isAllowedOrigin("http://localhost:3010", allowedProd));
  const allowedDev = allowedOrigins({ siteOrigin: "https://zeugnio.ch", requestOrigin: "http://localhost:3000", production: false });
  ok("Entwicklung: Dev-Server erlaubt", isAllowedOrigin("http://localhost:3000", allowedDev));

  // ------------------------------------------------------------------------
  console.log("\nnext-Ziel (Open Redirect)");
  eq("normaler Pfad bleibt", sanitizeNext("/app/company"), "/app/company");
  eq("//fremd abgelehnt", sanitizeNext("//boese.example"), "/app/dashboard");
  eq("/\\fremd abgelehnt", sanitizeNext("/\\boese.example"), "/app/dashboard");
  eq("Steuerzeichen abgelehnt", sanitizeNext("/app\n/x"), "/app/dashboard");
  eq("absolute Adresse abgelehnt", sanitizeNext("https://boese.example"), "/app/dashboard");

  // ------------------------------------------------------------------------
  console.log("\nKonfiguration");
  const saved = { secret: process.env.ZEUGNIO_AUTH_SECRET, site: process.env.NEXT_PUBLIC_SITE_URL };
  process.env.ZEUGNIO_AUTH_SECRET = "zu-kurz";
  ok("zu kurzes Geheimnis: Fehler", throws(() => authSecret()));
  delete process.env.ZEUGNIO_AUTH_SECRET;
  ok("fehlendes Geheimnis: Fehler", throws(() => authSecret()));
  process.env.NEXT_PUBLIC_SITE_URL = "https://test.zeugnio.ch/";
  eq("siteOrigin aus NEXT_PUBLIC_SITE_URL, ohne Schrägstrich", siteOrigin(), "https://test.zeugnio.ch");
  for (const [k, v] of [["ZEUGNIO_AUTH_SECRET", saved.secret], ["NEXT_PUBLIC_SITE_URL", saved.site]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  // Den Schalter ZEUGNIO_AUTH gibt es seit B2 nicht mehr. Steht er noch in einer .env
  // (auch als "supabase"), darf er nichts bewirken: kein Code liest ihn.
  const roots = ["app", "lib", "components", "middleware.ts"].map((p) => path.join(__dirname, "..", p));
  const leser: string[] = [];
  const walk = (p: string) => {
    if (statSync(p).isDirectory()) return readdirSync(p).forEach((name) => walk(path.join(p, name)));
    if (/\.(ts|tsx|mjs|js)$/.test(p) && /env\.ZEUGNIO_AUTH(?![_A-Z])|["'`]ZEUGNIO_AUTH["'`]/.test(readFileSync(p, "utf8"))) leser.push(p);
  };
  roots.forEach(walk);
  ok("kein Code liest den alten Schalter ZEUGNIO_AUTH", leser.length === 0, leser.join(", "));

  const sql = readFileSync(path.join(__dirname, "..", "supabase", "906_auth_eigen.sql"), "utf8");
  ok(`Login-Gültigkeit ${LOGIN_TTL_MINUTES} min wie in 906`, sql.includes(`interval '${LOGIN_TTL_MINUTES} minutes'`));
  ok(`höchstens ${LOGIN_MAX_TRIES} Versuche wie in 906`, sql.includes(`login_max_tries() returns integer  language sql immutable as $$ select ${LOGIN_MAX_TRIES} $$`));
  const sql910 = readFileSync(path.join(__dirname, "..", "supabase", "910_sitzung_14_tage.sql"), "utf8");
  ok(
    "Sitzung 14 Tage wie in 910",
    SESSION_TTL_SECONDS === 14 * 86400 &&
      sql910.includes("create or replace function auth.session_ttl() returns interval language sql immutable as $$ select interval '14 days' $$"),
  );
  ok(
    "910: auth_session_user verlängert nicht mehr",
    /create or replace function public\.auth_session_user[\s\S]*?\$\$;/.test(sql910) &&
      !/update auth\.sessions[\s\S]*?set expires_at = now\(\)/.test(
        (sql910.match(/create or replace function public\.auth_session_user[\s\S]*?\n\$\$;/) ?? [""])[0],
      ),
  );
  const sessionUserBody = (sql910.match(/create or replace function public\.auth_session_user[\s\S]*?\n\$\$;/) ?? [""])[0];
  ok(
    "910: auth_session_user prüft created_at gegen die Dauer und schreibt nicht",
    sessionUserBody.includes("s.created_at > now() - auth.session_ttl()") && !/\bupdate\b/i.test(sessionUserBody),
  );
  const cleanupBody = (sql910.match(/create or replace function public\.auth_cleanup[\s\S]*?\n\$\$;/) ?? [""])[0];
  ok(
    "910: auth_cleanup löscht auch Sitzungen über der Dauer",
    cleanupBody.includes("created_at <= now() - auth.session_ttl()"),
  );
  const middlewareSrc = readFileSync(path.join(__dirname, "..", "middleware.ts"), "utf8");
  ok(
    "Middleware erneuert das Sitzungs-Cookie nicht mehr (setzt nur das Löschen)",
    !/\bsessionCookie\(/.test(middlewareSrc) &&
      (middlewareSrc.match(/cookies\.set\(/g) ?? []).length === 1 &&
      /const c = clearedSessionCookie\(\);\s*response\.cookies\.set\(c\.name, c\.value, c\.options\)/.test(middlewareSrc),
  );

  // ------------------------------------------------------------------------
  console.log("\nSpeichern nach Ablauf der Anmeldung");
  const fail401 = await ensureSaved(new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }), "x").then(
    () => null,
    (e: unknown) => e,
  );
  ok("401 wird zu SessionExpiredError", isSessionExpired(fail401));
  eq("Meldung sagt, was zu tun ist", (fail401 as Error | null)?.message, SESSION_EXPIRED_MESSAGE);
  const fail500 = await ensureSaved(new Response(JSON.stringify({ error: "Kaputt" }), { status: 500 }), "x").then(
    () => null,
    (e: unknown) => e,
  );
  ok("anderer Fehler: Meldung der Route, kein Ablauf", !isSessionExpired(fail500) && (fail500 as Error).message === "Kaputt");
  const failHtml = await ensureSaved(new Response("<html>502</html>", { status: 502 }), "Speichern fehlgeschlagen").then(
    () => null,
    (e: unknown) => e,
  );
  eq("ohne JSON: allgemeine Meldung", (failHtml as Error).message, "Speichern fehlgeschlagen");
  ok("Erfolg wirft nicht", (await ensureSaved(new Response("{}", { status: 200 }), "x").then(() => true, () => false)) === true);
  const workspaceSrc = readFileSync(path.join(__dirname, "..", "components", "app", "certificate-rich-workspace.tsx"), "utf8");
  ok(
    "Editor: nutzt ensureSaved, fragt vor dem Verlassen und speichert beim Zurückkommen",
    workspaceSrc.includes('ensureSaved(res, "Speichern fehlgeschlagen")') &&
      workspaceSrc.includes('addEventListener("beforeunload"') &&
      workspaceSrc.includes('addEventListener("focus"'),
  );

  console.log(`\n${passed} bestanden, ${failed} fehlgeschlagen`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
