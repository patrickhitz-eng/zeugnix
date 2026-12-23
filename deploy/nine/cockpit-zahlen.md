# Zahlen fürs Produkt-Cockpit: Auslieferung

> Stand: 23.12.2026 · Entwurf: `docs/superpowers/specs/2026-12-23-cockpit-zahlen-design.md` · Plan: im Cockpit-Repo `docs/superpowers/plans/2026-12-23-cockpit-zeugnio-zahlen.md`
> Die Serverschritte macht Silvan. Claude hat keinen Zugang zu advisori01.

## Worum es geht

zeugnio beantwortet neu `GET /internal/metrics` mit Zählwerten fürs Produkt-Cockpit (`https://cockpit.benchmark-ag.ch`). Die Antwort enthält nur Summen über die ganze Plattform: ausgestellte Zeugnisse, Konten, Anmeldungen, je mit Tageswerten der letzten 30 Tage, dazu zehn Bestandszahlen. Keine Namen, keine Mailadressen, keine Zahl pro Firma.

Die Adresse antwortet nur, wenn alles zusammen stimmt:

- Die Anfrage kommt direkt auf `127.0.0.1:3010`, also nicht über nginx (nginx setzt `X-Real-IP`, und dann ist die Antwort zu).
- Methode `GET`.
- Kopf `Authorization: Bearer <Token>` mit dem Wert aus `COCKPIT_TOKEN`.

Diese eine Anfrage beantwortet die Middleware selbst. Eine Seite oder Route unter `/internal/metrics` gibt es nicht. Jede andere Anfrage ist darum eine gewöhnliche unbekannte Adresse mit derselben 404-Seite. Ohne `COCKPIT_TOKEN` in der `.env` ist die Adresse ganz zu.

Dazu kommt die Migration `supabase/913_cockpit_kennzahlen.sql`. Sie legt drei Dinge an:

- die Zählfunktion `public.cockpit_kennzahlen()`,
- die Tabelle `auth.anmeldungen_pro_tag` (nur Tag und Anzahl),
- einen Trigger auf `auth.sessions`, der jede neue Anmeldung dort mitzählt.

Ein Trigger ist eine Regel in der Datenbank, die bei jedem neuen Eintrag in einer Tabelle von selbst läuft. Scheitert das Zählen, gelingt die Anmeldung trotzdem; es gibt dann nur eine Warnung im Log der Datenbank.

## Reihenfolge

1. Token erzeugen (lokal).
2. Token in die `.env` von zeugnio.
3. zeugnio ausliefern.
4. Migration 913 von Hand, PostgREST neu laden.
5. Prüfungen bei zeugnio.
6. Erst danach: Cockpit (Pull Request mergen, Token in die `.env` des Cockpits, ausliefern, abnehmen).

Warum das Cockpit zuletzt kommt: Sobald das Cockpit die neue Quelle liest, fragt es jede Minute nach Zahlen. Liefert zeugnio sie noch nicht, meldet das Cockpit zeugnio als ausgefallen.

## Schritt 1: Token erzeugen

In **Windows PowerShell** auf dem Dell. Der Befehl erzeugt 32 Zufallsbytes als 43 Zeichen aus Buchstaben, Ziffern, `-` und `_` (base64url) und legt sie in die Zwischenablage, ohne sie anzuzeigen:

```powershell
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64url'))" | Set-Clipboard
```

Den Wert im Passwortmanager als neuen Eintrag «Cockpit-Token zeugnio» ablegen. Derselbe Wert kommt in zwei `.env`-Dateien: bei zeugnio als `COCKPIT_TOKEN`, beim Cockpit als `COCKPIT_TOKEN_ZEUGNIO`. Danach die Zwischenablage überschreiben:

```powershell
Set-Clipboard -Value " "
```

## Schritt 2: Token in die `.env` von zeugnio

Voraussetzung: Der Pull Request ist in `main` von zeugnio gemergt.

Am Server anmelden, in **Windows PowerShell**:

```powershell
ssh www-zeugnio@advisori01.nine.ch
```

Die folgenden Schritte laufen in **Bash auf dem Server**, als `www-zeugnio`.

Zuerst sicherstellen, dass die `.env` mit einem Zeilenumbruch endet, sonst klebt der neue Eintrag an der letzten Zeile:

```bash
[ -z "$(tail -c1 "$HOME/zeugnio/shared/.env")" ] || echo >> "$HOME/zeugnio/shared/.env"
```

Dann den Token eintragen. `read -rs` liest verdeckt: Befehl ausführen, Wert aus dem Passwortmanager einfügen, Enter. So steht der Wert weder auf dem Bildschirm noch im Befehlsverlauf.

```bash
read -rs WERT && printf 'COCKPIT_TOKEN=%s\n' "$WERT" >> "$HOME/zeugnio/shared/.env"; unset WERT
```

Prüfen, ob er angekommen ist. Der Befehl zählt nur Zeilen in der richtigen Form und zeigt keinen Wert:

```bash
grep -cE '^COCKPIT_TOKEN=[A-Za-z0-9_-]{43,}$' "$HOME/zeugnio/shared/.env"
```

Erwartet: `1`. Bei `0` war das Einfügen leer oder falsch, bei `2` steht der Eintrag doppelt. Dann die Zeile löschen und den `read -rs`-Befehl wiederholen:

```bash
sed -i '/^COCKPIT_TOKEN=/d' "$HOME/zeugnio/shared/.env"
```

## Schritt 3: zeugnio ausliefern

```bash
"$HOME/kit/deploy.sh" zeugnio main
```

Erwartet:

- Die Prüfung der `.env` vor dem Bauen meldet zu `COCKPIT_TOKEN` keinen Befund.
- Der Build ist grün, darin auch die neuen Tests `test:cockpit`.
- Das Kit findet keine offene Migration unter 900. 913 spielt es nicht ein, weil Dateien ab 900 von Hand laufen.
- Der neue Release startet, und `/api/health` antwortet mit `ok`.

Bricht das Kit ab, läuft die bisherige Version weiter. Dann hier stoppen und die Ausgabe melden.

Bis Schritt 4 erledigt ist, antwortet `/internal/metrics` auch mit Token nur mit `503`. Das schadet nicht: Das Cockpit fragt dort noch nicht.

## Schritt 4: Migration 913 von Hand

Die Datei liegt jetzt im ausgelieferten Release. Die stündliche Sicherung der Datenbank läuft; 913 legt nur Neues an und ändert keine bestehenden Daten.

Vorher drei Abfragen, die nur lesen und keine Personendaten zeigen:

```bash
psql -w -X -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -c "select tableowner from pg_tables where schemaname = 'auth' and tablename = 'sessions'" -c "show statement_timeout" -c "select count(*) as final_ohne_hash from public.certificates where status::text in ('final', 'revoked') and hash is null"
```

Erwartet:

- **Eigentümer** von `auth.sessions`: `nmd_zeugnio` oder `nmd_zeugnio_rw`. Nur der Eigentümer darf einen Trigger anlegen. Steht dort etwas anderes, hier anhalten und melden.
- **`statement_timeout`**: `0`. Ein anderer Wert stört nicht, aber bitte melden.
- **`final_ohne_hash`**: `0`. Sonst könnte die Zahl der ausgestellten Zeugnisse beim Löschen eines solchen Zeugnisses sinken. Das stört nichts, aber bitte melden.

```bash
cd "$HOME/zeugnio/current" && psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -X -v ON_ERROR_STOP=1 -f supabase/913_cockpit_kennzahlen.sql
```

Erwartet: kein `ERROR`. 913 darf mehrfach laufen; ein zweiter Lauf zählt die Anmeldungen nicht doppelt.

Bricht der Lauf mit `canceling statement due to lock timeout` ab, schrieb gerade eine andere Transaktion in die Tabelle der Sitzungen, etwa eine Anmeldung oder das Aufräumen alter Sitzungen. 913 wartet höchstens fünf Sekunden auf die Sperre und gibt dann auf, damit neue Anmeldungen nicht länger anstehen. Es ist nichts geändert; den Befehl nochmals ausführen. Bricht er auch beim dritten Mal ab, anhalten und melden.

PostgREST hält das Schema im Zwischenspeicher. Ohne Neuladen kennt die Daten-API die neue Funktion nicht:

```bash
systemctl --user reload postgrest
```

## Schritt 5: Prüfungen bei zeugnio

Alle in **Bash auf dem Server**, als `www-zeugnio`.

**a) Ohne Token bleibt die Adresse zu.**

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3010/internal/metrics
```

Erwartet: `404`.

**b) Mit Token kommen Zahlen, und über nginx bleibt es zu.** Der Token wird einmal verdeckt eingelesen und für zwei Abfragen gebraucht. Die erste geht direkt an die App und zeigt nur Produkt, Umgebung, die drei Zähler und die Zahl der Zusatzwerte. Die zweite geht über die öffentliche Adresse, also über nginx. Den Token reicht `printf` über die Standardeingabe an `curl` weiter (`-K -`). So steht er nie in der Befehlszeile, die andere Benutzer des Servers kurz sehen könnten:

```bash
read -rs WERT; printf 'header = "Authorization: Bearer %s"\n' "$WERT" | curl -s -K - http://127.0.0.1:3010/internal/metrics | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const p=JSON.parse(s);console.log(p.product,p.env,JSON.stringify(p.counters),Object.keys(p.extras).length+' Zusatzwerte, Organisationen '+p.extras.Organisationen)})"; printf 'header = "Authorization: Bearer %s"\n' "$WERT" | curl -s -K - -o /dev/null -w 'ueber nginx: %{http_code}\n' https://zeugnio.ch/internal/metrics; unset WERT
```

Erwartet, in zwei Zeilen:

```text
zeugnio production {"items":…,"accounts":…,"logins":…} 10 Zusatzwerte, Organisationen …
ueber nginx: 404
```

`accounts` und `Organisationen` sind grösser als 0, denn es gibt schon Konten und Organisationen. Steht bei einem der beiden `0`, hier anhalten und melden: Dann sieht die Funktion die Tabellen nicht, und das Cockpit zeigt falsche Nullen.

Steht in der ersten Zeile eine Fehlermeldung von node (etwa `SyntaxError` oder `TypeError`), kam keine Zahlenantwort. Dann den Statuscode ansehen (wieder mit `read -rs WERT` davor und `unset WERT` danach):

```bash
read -rs WERT; printf 'header = "Authorization: Bearer %s"\n' "$WERT" | curl -s -K - -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3010/internal/metrics; unset WERT
```

Was der Code bedeutet:

- `000`: zeugnio antwortet auf Port 3010 gar nicht. `pm2 status zeugnio` zeigt, ob die App läuft.
- `404`: Der Token in der `.env` passt nicht zum eingefügten Wert, oder er hat nicht die richtige Form (Schritt 2).
- `503`: Die Datenbankfunktion fehlt (Schritt 4 samt Neuladen), oder die Antwort der Datenbank hatte nicht die erwartete Form. Das Log nennt nur einen Fehlercode:

```bash
pm2 logs zeugnio --lines 200 --nostream | grep '\[cockpit\]' | tail -n 5
```

**c) Von aussen gleicht die Adresse jeder unbekannten.** In **Windows PowerShell** auf dem Dell:

```powershell
foreach ($p in "/internal/metrics", "/internal/metricz") { curl.exe -s -o NUL -w "$p %{http_code} %{size_download}`n" "https://zeugnio.ch$p" }
```

Erwartet: zwei Zeilen mit `404` und derselben Grösse in Bytes. Die Vergleichsadresse `/internal/metricz` gibt es nicht; sie ist gleich lang, weil die 404-Seite die aufgerufene Adresse mitführen kann.

**c2) Jeder Weg über nginx setzt `X-Real-IP`.** Die Sperre gegen Anfragen von aussen verlässt sich darauf. Der Befehl listet jede nginx-Datei, die auf Port 3010 zeigt, mit der Zahl ihrer `X-Real-IP`-Zeilen, und zuletzt, wie viele Dateien er gefunden hat:

```bash
n=0; for f in $(grep -l ':3010' /etc/nginx/user-vhosts/*.conf); do n=$((n+1)); printf '%s ' "$f"; grep -c 'proxy_set_header *X-Real-IP *\$remote_addr' "$f"; done; echo "Dateien: $n"
```

Erwartet: die letzte Zeile `Dateien:` mit 1 oder mehr, und jede Zeile darüber endet mit `1` oder mehr. Steht `Dateien: 0`, endet eine Zeile mit `0`, oder ist der Ordner für `www-zeugnio` nicht lesbar, das melden. Der Token schützt dann weiter, aber die zweite Sperre fehlt auf diesem Weg.

**d) Anmeldungen werden gezählt.** Zuerst den Stand vor der Anmeldung ansehen:

```bash
psql -w -X -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -c "select tag, anzahl from auth.anmeldungen_pro_tag order by tag desc limit 3"
```

Dann einmal bei https://zeugnio.ch anmelden, mit Code oder Link per Mail, und auf dem Server dieselbe Abfrage nochmals:

```bash
psql -w -X -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -c "select tag, anzahl from auth.anmeldungen_pro_tag order by tag desc limit 3"
```

Erwartet: Die Zeile von heute ist mindestens um 1 höher als vor der Anmeldung (mehr, wenn sich in der Zwischenzeit noch jemand angemeldet hat). Gibt es heute noch keine Zeile, steht sie jetzt mit `1` da.

## Schritt 6: Cockpit

Erst wenn Schritt 5 a) bis d) stimmen, das Claude melden. Claude mergt dann den Pull Request im Cockpit-Repo, sobald dessen CI grün ist. Bis dahin ist er als Entwurf markiert, damit ihn niemand zu früh mergt. Die Schritte fürs Cockpit stehen im Cockpit-Repo im Fahrplan, Abschnitt «Auslieferung der Zahlen von zeugnio».

## Der Weg zurück

Es gibt drei Wege. Sie sind unabhängig und lassen die Daten in der Datenbank, wie sie sind. Die ersten beiden schliessen die Adresse, der dritte stellt nur das Zählen ab.

**Vor den ersten beiden Wegen zuerst das Cockpit**, falls es zeugnio schon mit Zahlen liest (Schritt 6 erledigt). Sonst meldet es zeugnio als ausgefallen, sobald die Adresse hier zu ist. Für den dritten Weg ist das nicht nötig, die Adresse bleibt offen. Als `www-cockpit`, wie im Fahrplan des Cockpits, Teil B:

```bash
"$HOME/kit/deploy.sh" cockpit --rollback
```

**Nur die Adresse schliessen**, ohne alte Version: die Zeile aus der `.env` löschen und zeugnio neu starten. Next.js liest die `.env` beim Start.

```bash
sed -i '/^COCKPIT_TOKEN=/d' "$HOME/zeugnio/shared/.env" && pm2 restart zeugnio
```

**Die vorherige Version von zeugnio starten:**

```bash
"$HOME/kit/deploy.sh" zeugnio --rollback
```

Die Datenbank bleibt dabei, wie sie ist. Das stört die vorherige Version nicht: Sie ruft die neue Funktion nie auf, und der Trigger zählt nur mit.

**Den Trigger abstellen**, falls Anmeldungen klemmen und der Verdacht auf ihn fällt. Der Befehl schaltet ihn aus, ohne ihn zu löschen. Er wartet höchstens fünf Sekunden auf eine Sperre und hält dabei niemanden auf, der nur liest, auch nicht die Sicherung. Bei `lock timeout` einfach nochmals ausführen:

```bash
psql -w -X -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -v ON_ERROR_STOP=1 -c "set lock_timeout = '5s'" -c "alter table auth.sessions disable trigger trg_zaehle_anmeldung"
```

Danach zählt zeugnio keine Anmeldungen mehr, sonst ändert sich nichts. Wieder einschalten:

```bash
psql -w -X -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -v ON_ERROR_STOP=1 -c "set lock_timeout = '5s'" -c "alter table auth.sessions enable trigger trg_zaehle_anmeldung"
```

## Datenschutz

advisori ist für die Zeugnisdaten Auftragsverarbeiterin der Kunden. Der AVV, § 3, verbietet eigene Zwecke. Die Zählwerte sind Summen über die ganze Plattform, ohne Bezug zu einer Person oder Firma. Sie dienen dem Betrieb (Ist der Dienst gesund? Wird er genutzt?). Darum bleiben Datenschutzerklärung und AVV unverändert. Das ist keine Rechtsberatung.

Neu zu prüfen ist das in zwei Fällen:

- wenn das Joint Venture zeugnio übernimmt,
- wenn Zahlen pro Firma gewünscht werden.

Begründung im Entwurf, Abschnitt 5.6.
