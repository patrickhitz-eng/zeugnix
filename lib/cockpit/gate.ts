import { hasBearerSecret } from "../secret-compare";

/**
 * zeugnio – Schranke vor /internal/metrics (Zahlen fürs Produkt-Cockpit)
 * ----------------------------------------------------------------------------
 * Durch darf nur ein `GET` mit richtigem Token, das von der Maschine selbst
 * kommt. Von aussen läuft jede Anfrage über nginx, und nginx setzt `X-Real-IP`
 * und `X-Forwarded-For`. Ist einer der beiden Köpfe da, auch leer, bleibt die
 * Schranke zu, selbst bei richtigem Token.
 *
 * Ohne Server-Abhängigkeiten, damit `npm run test:cockpit` das Modul laden kann.
 */

export const COCKPIT_PATH = "/internal/metrics";
/** Dorthin wird alles Abgewiesene umgeschrieben: die gewöhnliche 404-Seite. */
export const NOT_FOUND_PATH = "/nicht-vorhanden-404";
/** 32 Zufallsbytes sind 43 Zeichen base64url oder 64 Zeichen hex. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,}$/;

export function tokenState(token: string | undefined): "fehlt" | "ungueltig" | "ok" {
  if (!token?.trim()) return "fehlt";
  return TOKEN_PATTERN.test(token) ? "ok" : "ungueltig";
}

export function cockpitAllowed(req: { method: string; headers: Headers }, token: string | undefined): boolean {
  if (tokenState(token) !== "ok") return false;
  if (req.method !== "GET") return false;
  if (req.headers.has("x-real-ip") || req.headers.has("x-forwarded-for")) return false;
  return hasBearerSecret(req.headers.get("authorization"), token);
}
