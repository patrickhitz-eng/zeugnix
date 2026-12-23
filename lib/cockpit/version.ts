import { execFileSync } from "node:child_process";

/**
 * zeugnio – welcher Stand läuft (für das Produkt-Cockpit)
 * ----------------------------------------------------------------------------
 * Einmal beim Laden bestimmt: Ein `git pull` ohne Neustart darf die Angabe
 * nicht ändern.
 */

/** Kurzer Commit-Hash des ausgecheckten Codes oder null. Wirft nie. */
export function readCommit(cwd: string = process.cwd()): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
      cwd,
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      encoding: "utf8",
    }).trim();
    return /^[0-9a-f]{7,40}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

export const STARTED_VERSION: { commit: string | null; startedAt: string } = {
  commit: readCommit(),
  startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
};
