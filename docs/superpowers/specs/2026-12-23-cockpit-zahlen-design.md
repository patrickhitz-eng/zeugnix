# Entwurf: zeugnio liefert Zahlen ans Produkt-Cockpit

> Stand 23.12.2026 · von Silvan freigegeben am 23.12.2026 · Etappe 6 des Cockpit-Entwurfs
> Grundlage: `advisori-produkt-cockpit/docs/superpowers/specs/2026-12-18-produkt-cockpit-design.md`, Abschnitte 5.3 (Schnittstelle der Produkte), 5.9 (Datenschutz) und 5.12 Punkt 6. Vorbild ist benchmark: `routes/internal.js` und `services/cockpitMetrics.js` im Repo `benchmark-app`.

## 1. Absicht

zeugnio ist in der Pilotphase (kostenlos bis 31.3.2027). Silvan will im Produkt-Cockpit sehen, ob die Pilotkunden zeugnio wirklich nutzen, und merken, wenn etwas klemmt. Heute prüft das Cockpit bei zeugnio nur das Lebenszeichen `/api/health` (seit Plan 4b, 23.12.2026). Neu liefert zeugnio Zählwerte, und die Quelle `zeugnio` im Cockpit wechselt von der Art `health` zur Art `metrics`. Die Kennung `zeugnio` bleibt.

## 2. Ziele, Nicht-Ziele, Anti-Ziele

**Ziele**
- zeugnio beantwortet `GET /internal/metrics` nach Vertrag Fassung 1 des Cockpits, nur vom Server selbst und nur mit Token.
- Das Cockpit zeigt die zeugnio-Kachel mit drei Zahlen und Verlauf, die Zusatzzahlen auf der Detailseite und meldet neue Zeugnisse, neue Konten und neue Versionen.
- Schlägt eine Prüfung von zeugnio fehl (Schriften, Umgebung, Signaturschlüssel), meldet das Cockpit einen Alarm mit dem Namen der Prüfung.

**Nicht-Ziele**
- Der Block `security` (Admin-Einträge, auffällige Konten). Er kommt mit Etappe 4.
- Ein Fehlerzähler. Fehler stehen nur im Log; ein Zähler im Arbeitsspeicher fiele bei jedem Neustart auf 0.
- Albis Run. Seine Zahlen warten auf die Klärung mit dem Verein.
- Änderungen an PR #144 (Kennzahlen-Zugang per psql, Schema `auswertung`).

**Anti-Ziele** (wäre ein Fehlschlag, auch wenn es technisch läuft)
- Ein Name, eine Mailadresse, ein Firmenname, ein Zeugnistext, eine Kennung (ID), ein Hash oder eine IP in der Antwort.
- Zahlen pro Firma oder Organisation. Bei wenigen Pilotkunden wäre eine solche Zahl ein Einblick in genau eine Firma (gleiche Regel wie Schema `auswertung` in PR #144).
- Eine Anmeldung bei zeugnio, die wegen der Zählung scheitert.
- Eine Adresse, die von aussen als vorhanden erkennbar ist.

## 3. Rahmen aus dem Code

- Die App lauscht nur auf `127.0.0.1:3010` (`deploy/nine/ecosystem.config.cjs`). Von aussen kommt man nur über nines nginx, und der setzt `X-Real-IP` (`lib/client-ip.ts`). nginx setzt `X-Real-IP $remote_addr` und hängt die Adresse an `X-Forwarded-For` an (`docs/nginx/zeugnio.ch.conf`). Next.js 15.5.29 setzt `X-Forwarded-For` selbst auf die Absender-Adresse, wenn der Kopf fehlt (`base-server.js`). Eine Anfrage ohne `X-Real-IP`, deren `X-Forwarded-For` fehlt oder genau eine Loopback-Adresse ist, kommt also vom Server selbst. (Berichtigt am 23.12.2026 nach der Prüfung von Aufgabe 2; die erste Fassung verlangte «ohne `X-Forwarded-For`», das hätte die Adresse nie geöffnet.)
- Die App liest Daten nur über PostgREST, und PostgREST liefert nur das Schema `public` aus. Die Tabellen in `auth` sind für alle Rollen der App gesperrt. Zugriff gibt es nur über Funktionen mit `security definer`, die nur `service_role` ausführen darf (Muster `supabase/906_auth_eigen.sql`).
- Sitzungen (`auth.sessions`) löscht `auth_cleanup()` nach Ablauf (14 Tage, 910), Anmelde-Anforderungen nach 24 Stunden. Eine fortlaufende Zahl der Anmeldungen gibt es darum heute nicht.
- Die Löschfunktion (036) entfernt Konten und Zeugnisse. Ein gelöschtes, ausgestelltes Zeugnis bleibt als Eintrag ohne Personendaten in `certificate_register`, ein gelöschtes Konto als Zeile mit `scope = 'account'` in `deletion_log`.
- Eine neue Tabelle in `public` bekäme über `901_nine_rechte.sql` und die Vorgaberechte Lese- und Schreibrechte für `anon` und `authenticated`. Eine Tabelle nur für den Server gehört darum ins Schema `auth`.
- Migrationen unter 900 spielt `deploy.sh` selbst ein, und zwar auf einer frischen Datenbank vor den Dateien ab 900. Dort gibt es das Schema `auth` aber erst mit 900. Eine Migration, die `auth.*` anfasst, muss darum eine Datei ab 900 sein und wird von Hand eingespielt. PR #144 belegt 911_0, 911 und 912. Diese Arbeit nimmt **913**.
- Das zeugnio-Repo hat kein CI. Die Tests sind `tsx`-Skripte und SQL-Dateien für psql.
- Für Route Handlers beantwortet Next.js 15 `OPTIONS` (und `HEAD` zu `GET`) selbst. Eine Route allein verriete also ihre Adresse.

## 4. Wege, die zur Wahl standen

| Weg | Urteil |
|---|---|
| **A. Zählfunktion in der Datenbank, Adresse in der App, Schutz in der Middleware** | **Gewählt.** Eine Abfrage, die Zählung geschieht in der Datenbank, nur Zahlen verlassen sie. Gleiches Muster wie die Anmeldung (906). |
| B. Zählen im App-Code über PostgREST | Scheitert an den gesperrten Tabellen in `auth`. Bräuchte zudem viele Abfragen, und Zeilen mit Zeitstempeln verliessen die Datenbank. |
| C. Die Sichten im Schema `auswertung` aus PR #144 nutzen | Für die App nicht erreichbar (nicht in PostgREST). Der PR ist seit 7.12. offen. Die Zahlen werden aber gleich definiert wie dort, damit beide dasselbe sagen. |

## 5. Der Entwurf

### 5.1 Was zeugnio liefert

Vertrag Fassung 1 (Cockpit-Entwurf 5.3), ohne `security`:
- `product: "zeugnio"`, `env` (wie benchmark: `COCKPIT_ENV`, sonst aus `NODE_ENV`), `generatedAt`.
- `version`: kurzer Commit des laufenden Codes (der Release-Ordner ist ein Git-Klon, `deploy/nine/deploy.sh`) oder `null`, dazu die Startzeit des Prozesses.
- `health`: `db: true`, wenn die Zählfunktion geantwortet hat. `checks`: `schriften`, `umgebung`, `signatur`, dieselben Prüfungen wie `/api/health`. Sie ziehen dafür in ein gemeinsames Modul um, damit beide Adressen dasselbe prüfen.
- `labels.items: "Zeugnisse"`.

**Zähler** (steigen nur, das Cockpit bildet Differenzen):

| Schlüssel | Bedeutung | Gezählt wird |
|---|---|---|
| `items` | ausgestellte Zeugnisse | `certificates` mit Status `final` oder `revoked`, dazu alle Einträge in `certificate_register` (gelöschte ausgestellte Zeugnisse) |
| `accounts` | Konten | `profiles`, dazu `deletion_log` mit `scope = 'account'` (gelöschte Konten) |
| `logins` | Anmeldungen | Summe der neuen Tagestabelle (5.2) |

**Tageswerte** der letzten 30 Tage, Kalendertage in Europe/Zurich, ohne leere Tage:
- `items` nach `finalized_at` (aus `certificates` und `certificate_register`)
- `accounts` nach `profiles.created_at`
- `logins` aus der Tagestabelle

**Zusatzzahlen** (Bestand, dürfen auch sinken; gleiche Definition wie `auswertung.ueberblick` in PR #144, wo es sie dort gibt):
- Organisationen · Firmen
- Zeugnisse im Entwurf (`draft`) · Zeugnisse bei Vorgesetzten (`pending_manager`) · Bewertung eingegangen (`manager_submitted`)
- Widerrufene Zeugnisse (in `certificates` und im Register)
- Einladungen an Vorgesetzte · davon abgegeben (`submitted_at` gesetzt)
- Echtheitsprüfungen (`verifications`)
- aktive Konten 7 Tage (`auth.users.last_sign_in_at` in den letzten 7 Tagen)

### 5.2 Anmeldungen zählen

- Neue Tabelle `auth.anmeldungen_pro_tag` (Tag, Anzahl): pro Kalendertag in Zürich eine Zahl, ohne Bezug zu einer Person. Sie wird nie gelöscht (eine Zeile pro Tag).
- Ein Trigger nach jedem neuen Eintrag in `auth.sessions` zählt den Tag um eins hoch. Ein Trigger ist eine Datenbank-Regel, die bei jeder Änderung einer Tabelle von selbst läuft. So bleibt `auth.open_session` aus 906 unverändert.
- **Eine Anmeldung darf an der Zählung nie scheitern:** Der Trigger fängt jeden eigenen Fehler ab und schreibt nur eine Warnung ins Datenbank-Log.
- Beim Einspielen werden die laufenden Sitzungen (höchstens 14 Tage zurück) einmal nachgezählt. Davor gibt es keinen Verlauf.
- Rechte wie `auth.sessions`: niemand ausser der Eigentümerin.

### 5.3 Die Zählfunktion

- `public.cockpit_kennzahlen()` gibt ein JSON mit `counters`, `daily` und `extras` zurück, nur Zahlen und Tage. Sie liest nur (`stable`), läuft mit `security definer` und festem `search_path`.
- Ausführen darf sie nur `service_role`. Von `public`, `anon` und `authenticated` wird das Recht ausdrücklich entzogen (neue Funktionen sind in PostgreSQL sonst für alle aufrufbar).
- Datei `supabase/913_cockpit_kennzahlen.sql`, idempotent, von Hand als `nmd_zeugnio` eingespielt, danach PostgREST neu laden.

### 5.4 Die Adresse `/internal/metrics`

- **Keine Route-Datei.** Die Middleware, die vor jeder Seite läuft, beantwortet die erlaubte Anfrage selbst (`lib/cockpit/metrics-response.ts`), mit `Cache-Control: no-store`. Erlaubt ist eine Anfrage nur, wenn alles stimmt:
  - Methode `GET`,
  - kein `X-Real-IP` (auch nicht leer), und `X-Forwarded-For` fehlt oder ist genau `127.0.0.1`, `::1` oder `::ffff:127.0.0.1` (keine Liste, nicht leer),
  - `COCKPIT_TOKEN` ist gesetzt und gültig (mindestens 43 Zeichen aus `A–Z a–z 0–9 _ -`, das sind 32 Zufallsbytes),
  - der Kopf `Authorization: Bearer …` passt, zeitkonstant verglichen (`lib/secret-compare.ts`).
- **Alles andere** läuft durch die Middleware wie jede unbekannte Adresse, mit derselben Sitzungsprüfung (ein ungültiges Sitzungs-Cookie wird gleich gelöscht). Weil es unter `/internal/metrics` keine Seite und keine Route gibt, ist die Adresse dann tatsächlich unbekannt: dieselbe 404-Seite, dieselben Köpfe, auch bei `OPTIONS` und `HEAD`, ohne Log-Zeile. Fällt die Middleware einmal aus, antwortet unter der Adresse gar nichts.
- Fehlt `COCKPIT_TOKEN`, bleibt die Adresse zu, der Rest der App läuft weiter. Ist er ungültig, steht das einmal im Log, nie der Wert.
- Ergebnis 30 Sekunden im Speicher, eine laufende Abfrage wird geteilt (wie benchmark).
- **Letzte Schranke vor dem Versand:** Die Antwort wird gegen eine feste Liste erlaubter Schlüssel geprüft (wie `assertCountsOnly` bei benchmark). Ein unbekannter Schlüssel oder ein Wert, der keine Zahl ist, gibt 503.
- Scheitert die Zählfunktion, lautet die Antwort 503 ohne Einzelheiten. Das Log nennt nur einen Fehlercode, nie die Meldung der Datenbank.
- **Warum so (berichtigt am 23.12.2026, nach der Prüfung am laufenden Server):** Eine Route allein verrät sich: `notFound()` gibt dort eine leere 404 statt der 404-Seite, und `OPTIONS` beantwortet Next.js selbst mit 204. Die erste Fassung leitete abgewiesene Anfragen darum in der Middleware auf eine Adresse um, die es nicht gibt. Next.js 15.5.29 schickt bei einer solchen Umleitung aber immer den Kopf `x-middleware-rewrite` mit (bei `RSC: 1` auch `x-nextjs-rewritten-path`), dazu andere Verbindungsköpfe. Die Adresse wäre so von aussen erkennbar gewesen. Ohne Route-Datei gibt es nichts umzuleiten.

### 5.5 Das Cockpit

- `src/config/sources.ts`: Die Quelle `zeugnio` wird `kind: "metrics"` mit `metricsUrl: "http://127.0.0.1:3010/internal/metrics"` und `tokenEnv: "COCKPIT_TOKEN_ZEUGNIO"`. `publicUrl` bleibt `https://zeugnio.ch/api/health`. Texte bleiben («Neues Zeugnis», «neue Zeugnisse»).
- Das nachgebaute Produkt (`npm run fake`) liefert auch eine zeugnio-Antwort, damit die Kachel lokal prüfbar ist.
- `scripts/check-env.mjs` und `.env.example` kennen `COCKPIT_TOKEN_ZEUGNIO`.
- Keine Migration im Cockpit. Regeln und Meldungen bleiben, wie sie sind: neues Zeugnis, neues Konto und neue Version gehen als Push hinaus, Anmeldungen nur ins Dashboard und in die Tagesübersicht.
- Doku: CLAUDE.md, die eigene Fahrplan-Zeile und im Cockpit-Entwurf 5.3 die Spalte zeugnio mit den Definitionen aus 5.1.

### 5.6 Datenschutz

- **Fluss:** zeugnio → Cockpit, auf demselben Server, innerhalb von advisori. Nur Zählwerte und Tage über die ganze Plattform. Vom Cockpit gehen wie bisher Art, Anzahl und Zeit an Microsoft (Teams) und an Resend (Mail).
- **Einschätzung:** Für die Zeugnisdaten ist advisori Auftragsbearbeiterin. Die AVV verbietet in § 3 die Nutzung für eigene Zwecke. Summen über alle Kunden, ohne Bezug zu einer Firma oder Person, sind Betrieb der Plattform und keine Nutzung der Zeugnisdaten. Die Datenschutzerklärung und die AVV bleiben darum unverändert, gleich wie bei benchmark (Cockpit-Entwurf 5.9). Das ist keine Rechtsberatung.
- **Neu ansehen, wenn** das Joint Venture zeugnio übernimmt (dann gehen die Zahlen an eine andere Firma) oder wenn Zahlen pro Firma dazukommen sollen.
- Der Pull Request nennt den Fluss ausdrücklich, damit Patrick ihn im eigenen Repo sieht.

### 5.7 Tests

- **zeugnio, `tsx`:** `scripts/test-cockpit-metrics.ts` für Schutz (kein Token, falscher Token, zu kurzer Token, Weiterleitungs-Kopf, falsche Methode), Liste erlaubter Schlüssel, Formung der Antwort und Zwischenspeicher. Läuft im `prebuild` mit, damit ein Build mit kaputter Schranke scheitert.
- **zeugnio, SQL:** `scripts/test-cockpit-kennzahlen.sql` gegen eine Wegwerf-Datenbank mit allen Migrationen: Zählung stimmt, gelöschte Zeugnisse und Konten bleiben gezählt, der Trigger zählt, eine Anmeldung gelingt auch bei kaputtem Zähler, `anon` und `authenticated` dürfen die Funktion nicht ausführen, die Antwort hat nur erlaubte Schlüssel.
- **Typprüfung und Build** grün. Weil es kein CI gibt, belegt der PR die Läufe.
- **Cockpit, vitest:** Quelle `zeugnio` als `metrics`, Abruf mit einer zeugnio-Antwort, nachgebautes Produkt. CI auf dem PR mit PostgreSQL.
- **Von Hand nach der Auslieferung:** `https://zeugnio.ch/internal/metrics` antwortet von aussen gleich wie eine unbekannte Adresse. Auf dem Server liefert die Adresse mit Token Zahlen.

### 5.8 Auslieferung (Kurzform, Einzelheiten im Plan)

1. Silvan erzeugt einen Token und trägt ihn in zeugnio als `COCKPIT_TOKEN` ein. Denselben Wert trägt er in Schritt 3 im Cockpit als `COCKPIT_TOKEN_ZEUGNIO` ein.
2. zeugnio: `~/kit/deploy.sh zeugnio main`, dann 913 per psql aus dem ausgelieferten Release einspielen, PostgREST neu laden, prüfen. (Berichtigt am 23.12.2026: zuerst ausliefern, damit 913 aus genau dem Stand kommt, der läuft. Einzelheiten in `deploy/nine/cockpit-zahlen.md`.)
3. Cockpit: ausliefern, prüfen, Kachel und Detailseite abnehmen.
4. Rollback, in dieser Reihenfolge: zuerst das Cockpit zurück auf den vorherigen Stand (Quelle wieder `health`), sonst meldet es zeugnio als ausgefallen. zeugnio: Ohne Token ist die Adresse zu. Die Funktion und die Tagestabelle schaden nicht, der Trigger lässt sich einzeln entfernen.

## 6. Dem Umsetzenden überlassen

- Genaue Namen in Code und SQL, Aufbau der Module.
- Wie die Middleware die erlaubte Anfrage beantwortet und alles andere durchlässt (festgelegt in 5.4). Belegt wird es mit einem Vergleich gegen eine unbekannte Adresse: gleicher Status, gleiche Seite, gleiche Köpfe.
- Wie die Startzeit bestimmt wird (der Code der Antwort lädt erst beim ersten Aufruf; die Startzeit des Prozesses ist genauer).
- Womit die SQL-Tests lokal laufen. Auf diesem Rechner gibt es kein PostgreSQL.

## 7. Entscheide von Claude (bitte beim Lesen prüfen)

- **Migration 913 statt 911:** PR #144 belegt 911_0, 911 und 912. Wird #144 nie gemergt, bleibt eine Lücke. Das schadet nicht, die Dateien ab 900 laufen von Hand.
- **Tagestabelle in `auth`, nicht in `public`:** In `public` bekäme sie über 901 Rechte für `anon` und `authenticated`.
- **Konten aus `profiles`, nicht aus `auth.users`:** gleich wie `auswertung.ueberblick` in PR #144. Beide entstehen zusammen (Trigger aus 902).
- **Widerrufene Zeugnisse mit Register:** Anders als `auswertung.ueberblick` zählen hier auch gelöschte widerrufene Zeugnisse mit, passend zum Zähler `items`.
- **Signaturschlüssel als Prüfung:** `/api/health` wertet einen fehlenden Schlüssel bewusst nicht als Ausfall. Im Cockpit gibt er einen Alarm, weil ein Zeugnis ohne Siegel sonst still durchgeht.
