/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // @react-pdf/renderer darf nicht ins Server-Bundle gezogen werden, sonst
  // crasht die PDF-Erzeugung auf Vercel-Serverless. Als externes Node-Modul
  // zur Laufzeit laden:
  serverExternalPackages: ["@react-pdf/renderer"],
  // Die eingebettete Inter-Schrift (public/fonts/*.ttf) wird von der PDF-Route
  // zur Laufzeit von der Platte gelesen (lib/pdf/certificate.tsx). Ohne diesen
  // Include würden die TTFs nicht in die Serverless-Function kopiert und die
  // PDF-Erzeugung auf Vercel bräche ("ENOENT ... Inter-Regular.ttf").
  outputFileTracingIncludes: {
    "/api/certificates/[id]/pdf": ["./public/fonts/*.ttf"],
  },
  experimental: {
    optimizePackageImports: ["clsx", "tailwind-merge"],
  },
  // Bildoptimierer (/_next/image) aus. zeugnio braucht ihn nur für den
  // Trust-Strip, dessen Bilder ohnehin klein und fertig sind. Der Optimierer
  // verarbeitet Bilder mit sharp/libvips auf dem Server; dort lagen im
  // November 2026 mehrere kritische Lücken (GHSA-2464-fhr4-w9xw,
  // GHSA-2xp9-vwfh-vxw4: Codeausführung ohne Anmeldung über SVG/AVIF).
  // Ohne Optimierer gibt es diese Angriffsfläche gar nicht erst. Siehe
  // docs/sicherheitstest-2026-11-24.md, Befund H4.
  images: {
    unoptimized: true,
  },
  // Statische Sicherheitsheader. Die Content-Security-Policy steht bewusst
  // NICHT hier, sondern in middleware.ts – sie braucht pro Request eine Nonce.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Stufe 1 nach dem Umzug zu nine (deploy/nine/cutover-reihenfolge.md,
          // Schritt 6.2): 7 Tage, weiter ohne Subdomains. Seit 20.11.2026 kommt
          // das Zertifikat von Let's Encrypt über nine (90 Tage, Erneuerung
          // automatisch). Bewiesen ist die Erneuerung erst nach dem ersten
          // Lauf, etwa Mitte Januar 2027. Fällt sie aus und läuft das
          // Zertifikat ab, sperrt HSTS die Seite in jedem Browser, der sie
          // kennt, ohne «Trotzdem fortfahren», und zwar so lange wie max-age.
          // Darum erst nach der ersten Erneuerung Stufe 2:
          // "max-age=63072000; includeSubDomains".
          // Kein `preload`: Preload ist praktisch irreversibel und würde
          // jeden Rollback verunmöglichen.
          {
            key: "Strict-Transport-Security",
            value: "max-age=604800",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
          },
          // Verhindert, dass Antworten mit Personendaten in fremden
          // Browser-Kontexten landen.
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "X-DNS-Prefetch-Control", value: "off" },
        ],
      },
      {
        // Die Seite hinter dem Link der Anmelde-Mail trägt das Token in der
        // Adresse (/auth/link?t=…). Ohne diese Zeile ginge die volle Adresse
        // beim nächsten Klick als Referer mit, auch an zeugnio selbst, und
        // stünde dann im Zugriffsprotokoll von nginx. Steht nach dem Block
        // "/:path*", weil bei gleichem Kopf der spätere Eintrag gilt.
        //
        // «strict-origin» und NICHT «no-referrer»: Als Referer geht nur
        // https://zeugnio.ch mit, nie Pfad oder Token. «no-referrer» wäre hier
        // falsch, weil diese Seite ein Formular per POST abschickt: Unter
        // «no-referrer» setzt der Browser bei einem Formular-POST den Kopf
        // `Origin: null` (Fetch-Standard, Formulare laufen nicht im Modus
        // «cors»), und /api/auth/link lehnt «null» als fremde Herkunft ab.
        // Die Anmeldung per Link scheiterte dann mit 403.
        source: "/auth/link",
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      },
      {
        // Dasselbe für die Token-Links ohne Konto: Einladung an die vorgesetzte
        // Person und Freigabe der unterzeichnenden Person. Der Token steht im
        // Pfad; mit «strict-origin-when-cross-origin» ginge der volle Pfad bei
        // jeder Anfrage innerhalb der Seite als Referer mit (Sicherheitstest
        // 24.11.2026, M4).
        source: "/app/invitations/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        source: "/app/signoffs/:path*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        // Team-Einladung: Der Token steht im Pfad (/app/einladung/<token>).
        // Wer nicht angemeldet ist, landet auf /login?next=/app/einladung/<token>,
        // dort steht er in der Query. Mit der globalen Regel ginge die volle
        // Adresse bei jeder Folgeanfrage der Seite (Skripte unter /_next, RSC)
        // als Referer mit und stünde ein weiteres Mal im nginx-Log
        // (Sicherheitstest 24.11.2026, M4; Nachprüfung 30.11.).
        // «strict-origin» wie bei /auth/link: nur https://zeugnio.ch geht mit.
        // Beide Seiten senden heute per fetch(), dabei bliebe `Origin` auch
        // unter «no-referrer» echt; «strict-origin» hält aber auch für ein
        // späteres normales Formular (dort würde «no-referrer» `Origin: null`
        // erzwingen, siehe oben).
        source: "/app/einladung/:path*",
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      },
      {
        source: "/login",
        headers: [{ key: "Referrer-Policy", value: "strict-origin" }],
      },
      {
        // Schriftdateien ändern sich faktisch nie. Wird doch einmal eine
        // ersetzt, braucht sie einen neuen Dateinamen – sonst sehen Bestands-
        // Browser ein Jahr lang die alte.
        source: "/fonts/web/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Der Worker heisst nach jedem pdfjs-Update gleich. Deshalb bewusst
        // KEIN immutable: Ein zwischengespeicherter Worker aus einer anderen
        // Version bricht die Zeugnisprüfung mit "API version does not match
        // Worker version". Revalidierung ist dank ETag billig.
        source: "/pdfjs/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
    ];
  },
};

export default nextConfig;
