import { existsSync } from "node:fs";
import path from "node:path";

import type { CockpitChecks } from "../cockpit/payload";

/**
 * zeugnio – Prüfungen am laufenden Server
 * ----------------------------------------------------------------------------
 * Gemeinsam für /api/health (Wortlaut) und /internal/metrics (nur wahr/falsch).
 * Die Befunde nennen nie einen Wert einer Variable.
 */

export function checkFonts(): string {
  const dir = path.join(process.cwd(), "public", "fonts");
  const missing = ["Inter-Regular.ttf", "Inter-Bold.ttf"].filter(
    (name) => !existsSync(path.join(dir, name)),
  );
  return missing.length === 0 ? "ok" : `fehlen (${missing.length} von 2)`;
}

export function checkEnv(): string {
  // Seit B2 (keine Supabase-Variablen mehr): Daten-API, Anmeldung und Mail. Ohne
  // RESEND_API_KEY kommt keine Anmelde-Mail an, und niemand kann sich anmelden.
  const required = [
    "DATA_API_URL",
    "DATA_API_JWT_SECRET",
    "ZEUGNIO_AUTH_SECRET",
    "RESEND_API_KEY",
    "NEXT_PUBLIC_SITE_URL",
    "CRON_SECRET",
  ];
  // Leer angelegte Variablen sind die gemeinste Falle: sie sehen gesetzt aus, und eine
  // Prüfung mit `in process.env` würde sie durchlassen.
  const missing = required.filter((name) => !process.env[name]?.trim());
  if (missing.length > 0) return `unvollständig (${missing.join(", ")})`;
  return "ok";
}

export function checkSigning(): string {
  // Fehlt der Schlüssel, läuft alles weiter — nur ohne Signatur (voller Bestandsschutz,
  // siehe lib/crypto/signing.ts). Das ist kein Fehler, aber im Betrieb ein Befund.
  return process.env.ZEUGNIO_SIGNING_PRIVATE_KEY?.trim() ? "ok" : "kein Schlüssel gesetzt";
}

/** Dieselben Prüfungen als wahr/falsch, für das Produkt-Cockpit. */
export function cockpitChecks(): CockpitChecks {
  return {
    schriften: checkFonts() === "ok",
    umgebung: checkEnv() === "ok",
    signatur: checkSigning() === "ok",
  };
}
