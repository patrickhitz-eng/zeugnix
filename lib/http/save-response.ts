/**
 * zeugnio – Antwort eines Speicher-Aufrufs im Browser auswerten
 * ----------------------------------------------------------------------------
 * Seit Migration 910 endet eine Anmeldung 14 Tage nach dem Login, ohne
 * Verlängerung. Das kann mitten in der Arbeit passieren. Die API antwortet
 * dann mit 401, und ein Editor mit automatischem Speichern zeigte bisher nur
 * «Fehler: Unauthorized». Wer daraufhin neu lädt, landet auf /login und
 * verliert, was seit dem Ablauf getippt wurde.
 *
 * Darum erkennt ensureSaved() den 401 eigens und wirft SessionExpiredError mit
 * einer Meldung, die sagt, was zu tun ist: in einem neuen Tab anmelden, diesen
 * Tab offen lassen. Das neue Sitzungs-Cookie gilt für alle Tabs, also klappt
 * das nächste Speichern im alten Tab wieder.
 *
 * Ohne Next-Abhängigkeiten (nur der Web-Standard `Response`), damit
 * `npm run test:auth` es direkt laden kann.
 */

export const SESSION_EXPIRED_MESSAGE =
  "Ihre Anmeldung ist abgelaufen. Melden Sie sich in einem neuen Tab an und lassen Sie diesen Tab offen. Danach wird hier wieder gespeichert.";

export class SessionExpiredError extends Error {
  constructor() {
    super(SESSION_EXPIRED_MESSAGE);
    this.name = "SessionExpiredError";
  }
}

export function isSessionExpired(err: unknown): err is SessionExpiredError {
  return err instanceof SessionExpiredError;
}

/**
 * Wirft, wenn die Antwort kein Erfolg ist: bei 401 SessionExpiredError, sonst
 * die Fehlermeldung der Route (`{ error }`) oder `fallback`.
 */
export async function ensureSaved(res: Response, fallback: string): Promise<void> {
  if (res.ok) return;
  if (res.status === 401) throw new SessionExpiredError();
  let message = fallback;
  try {
    const data: unknown = await res.json();
    const error = (data as { error?: unknown } | null)?.error;
    if (typeof error === "string" && error.trim()) message = error;
  } catch {
    // Kein JSON (z. B. Proxy-Fehlerseite): bei der allgemeinen Meldung bleiben.
  }
  throw new Error(message);
}
