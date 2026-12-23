import { hasBearerSecret } from "../secret-compare";

/**
 * zeugnio – Schranke vor /internal/metrics (Zahlen fürs Produkt-Cockpit)
 * ----------------------------------------------------------------------------
 * Durch darf nur ein `GET` mit richtigem Token, das von der Maschine selbst
 * kommt. Von aussen läuft jede Anfrage über nginx: nginx setzt immer
 * `X-Real-IP` und hängt die Adresse des Aufrufers an `X-Forwarded-For` an.
 * Ist `X-Real-IP` da, auch leer, bleibt die Schranke zu, selbst bei richtigem
 * Token.
 *
 * `X-Forwarded-For` darf dagegen nicht einfach fehlen müssen: Next.js füllt den
 * Kopf bei jeder Anfrage ohne ihn selbst mit der Adresse der Verbindung. Er
 * darf darum fehlen oder aus genau einer Loopback-Adresse bestehen. Ein von
 * aussen mitgeschicktes `127.0.0.1` wird durch das Anhängen zur Liste und
 * fällt durch.
 *
 * Ohne Server-Abhängigkeiten, damit `npm run test:cockpit` das Modul laden kann.
 */

export const COCKPIT_PATH = "/internal/metrics";
/** Dorthin wird alles Abgewiesene umgeschrieben: die gewöhnliche 404-Seite. */
export const NOT_FOUND_PATH = "/nicht-vorhanden-404";
/** 32 Zufallsbytes sind 43 Zeichen base64url oder 64 Zeichen hex. */
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,}$/;

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function tokenState(token: string | undefined): "fehlt" | "ungueltig" | "ok" {
  if (!token?.trim()) return "fehlt";
  return TOKEN_PATTERN.test(token) ? "ok" : "ungueltig";
}

export function cockpitAllowed(req: { method: string; headers: Headers }, token: string | undefined): boolean {
  if (tokenState(token) !== "ok") return false;
  if (req.method !== "GET") return false;
  if (req.headers.has("x-real-ip")) return false;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded !== null && !LOOPBACK.has(forwarded)) return false;
  return hasBearerSecret(req.headers.get("authorization"), token);
}
