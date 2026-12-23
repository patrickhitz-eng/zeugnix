import { PostgrestClient } from "@supabase/postgrest-js";
import { NextResponse } from "next/server";

import { createDataApiFetch, dataApiBase } from "../db/rest-rewrite";
import { cockpitChecks } from "../health/checks";
import { logError } from "../log";
import { assertCountsOnly, buildPayload, createSnapshot, resolveEnv } from "./payload";
import { STARTED_VERSION } from "./version";

/**
 * zeugnio – Antwort auf GET /internal/metrics (Zahlen fürs Produkt-Cockpit)
 * ----------------------------------------------------------------------------
 * Die Middleware ruft das nur für eine Anfrage auf, die cockpitAllowed()
 * durchlässt (lib/cockpit/gate.ts), und gibt die Antwort selbst zurück. Eine
 * Route unter /internal/metrics gibt es nicht; warum, steht in middleware.ts.
 *
 * Gezählt wird in der Datenbank (public.cockpit_kennzahlen(),
 * supabase/913_cockpit_kennzahlen.sql). Hier wird die Antwort nur geformt und
 * vor dem Versand gegen die feste Liste geprüft (lib/cockpit/payload.ts).
 *
 * Fehler: 503 ohne Einzelheiten. Das Log nennt nur einen Fehlercode, nie die
 * Meldung der Datenbank oder einen Antwortkörper.
 *
 * Der Datenclient wird hier gebaut wie createServiceClient() in
 * lib/db/supabase-server.ts (Rolle service_role), aber ohne dessen Import:
 * Der zieht next/headers und die Sitzung mit in die Middleware.
 */

const noStore = { "Cache-Control": "no-store" };

/** Nur Codes wie «PGRST202» oder «42883» kommen ins Log, alles andere als «error». */
const ERROR_CODE = /^[A-Za-z0-9_]{1,40}$/;

/** 30 Sekunden vorgehalten, eine laufende Abfrage wird geteilt. */
const snapshot = createSnapshot({
  collect: async () => {
    const db = new PostgrestClient(dataApiBase(), {
      schema: "public",
      fetch: createDataApiFetch({ role: "service_role" }),
    });
    const { data, error } = await db.rpc("cockpit_kennzahlen");
    if (error) {
      throw Object.assign(new Error("cockpit_kennzahlen fehlgeschlagen"), { code: error.code || "rpc" });
    }
    return buildPayload({
      kennzahlen: data,
      now: new Date(),
      env: resolveEnv(process.env),
      version: STARTED_VERSION,
      checks: cockpitChecks(),
    });
  },
});

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && ERROR_CODE.test(code) ? code : "error";
}

export async function cockpitMetricsResponse(): Promise<Response> {
  try {
    return NextResponse.json(assertCountsOnly(await snapshot()), { headers: noStore });
  } catch (error) {
    logError(`[cockpit] /internal/metrics: ${errorCode(error)}`);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: noStore });
  }
}
