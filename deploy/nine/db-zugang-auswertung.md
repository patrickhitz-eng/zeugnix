# Kennzahlen-Zugang zur Produktionsdatenbank (zeugnio_auswertung)

> Stand 07.12.2026 · Entscheid Silvan: Eigene Tools, Skripte und Claude lesen die Prod-DB
> **nur über Kennzahlen**, ohne Personendaten. Das Werkzeug ist `psql` über einen SSH-Tunnel.
> SQL: `supabase/911_0_auswertung_rolle.sql`, `911_auswertung.sql`, `912_auswertung_verify.sql`.

## Wie es funktioniert

```
Dell (PowerShell / Claude)                         advisori01 (nine)
psql -h 127.0.0.1 -p 15432  ──SSH-Tunnel──►  sshd  ──►  127.0.0.1:5432  PostgreSQL 17
         (lokaler Port)       nur Port 5432               nmd_zeugnio
                                                            └─ Rolle zeugnio_auswertung
                                                                 └─ liest NUR Schema auswertung
```

Drei Schlösser, jedes für sich:

1. **SSH-Schlüssel nur für den Tunnel.** In `authorized_keys` von `www-zeugnio` steht der
   Schlüssel mit `restrict,port-forwarding,permitopen="127.0.0.1:5432",command="/bin/false"`.
   Damit gibt es keine Shell, kein Kopieren von Dateien und keine Weiterleitung auf einen
   anderen Port (also nicht auf die Daten-API auf 3011 und nicht auf die App auf 3010). Nur
   die Datenbank ist erreichbar. Von aussen sind auf advisori01 weiterhin nur 22, 80 und 443
   offen; der Tunnel läuft über 22.
2. **Datenbankrolle ohne Rechte auf die Tabellen.** `zeugnio_auswertung` darf nur die Sichten
   (Views) im Schema `auswertung` lesen. Sie zählen über alle Kunden zusammen, nicht pro Firma.
   Auf `public` sieht die Rolle 0 Zeilen (die Zeilensicherheit greift, keine Regel nennt sie),
   auf `auth.*` hat sie gar kein Recht. Schreiben scheitert an fehlenden Rechten. 912 prüft
   das alles.
3. **Passwort der Rolle** mit Ablauf nach einem Jahr. Es liegt nur in der pgpass-Datei auf dem
   Dell, nie im Repository und nie im Chat.

Weil die Rolle technisch nur Kennzahlen sieht, darf Claude sie auch im **auto mode** abfragen.
Personendaten können so gar nicht in eine Claude-Sitzung gelangen. Darum ändert sich an der
Datenschutzerklärung (`RECIPIENTS`) nichts.

Die Sichten (Stand 07.12.2026): `ueberblick`, `aktivitaet_pro_woche`, `fk_durchlauf`,
`bewertungen_verteilung`, `bausteine`, `anmeldungen`, `rate_limit_lage`, `loeschungen`. Die Regeln
für neue Sichten stehen im Kopf von `911_auswertung.sql`.

## Einrichten (einmalig)

Voraussetzung: Der PR ist gemergt und mit `~/kit/deploy.sh zeugnio main` deployt. Dabei läuft
auch `047_funktionsrechte.sql`. Danach liegen 911 und 912 unter `~/zeugnio/current/supabase/`.

### 1. Rolle anlegen (als `www-data`, weil nur dort `pgadmin` liegt)

PowerShell auf dem Dell, im Repo-Ordner:

```powershell
scp supabase/911_0_auswertung_rolle.sql www-data@advisori01.nine.ch:911_0_auswertung_rolle.sql
ssh www-data@advisori01.nine.ch
```

Danach auf dem Server (Bash):

```bash
psql -h localhost -U pgadmin -d nmd_zeugnio -w -X -v ON_ERROR_STOP=1 -v app=nmd_zeugnio -f 911_0_auswertung_rolle.sql
```

Erwartet: Rolle mit `login t`, alle Sonderrechte `f`, Limit 2, `gueltig_bis` in einem Jahr,
`connect t`.

### 2. Passwort setzen

Zuerst auf dem Dell ein Passwort erzeugen (PowerShell) und in der Passwortablage notieren:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
```

Dann weiter auf dem Server als `www-data` (psql fragt zweimal danach, nichts landet in der
Befehlsgeschichte):

```bash
psql -h localhost -U pgadmin -d nmd_zeugnio -w -X -c '\password zeugnio_auswertung'
rm 911_0_auswertung_rolle.sql
exit
```

### 3. Sichten anlegen und prüfen (als `www-zeugnio`)

```powershell
ssh www-zeugnio@advisori01.nine.ch
```

```bash
cd ~/zeugnio/current
psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -X -v ON_ERROR_STOP=1 -f supabase/911_auswertung.sql
psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -X -v ON_ERROR_STOP=1 -f supabase/912_auswertung_verify.sql
psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -X -v ON_ERROR_STOP=1 -f supabase/903_nine_verify.sql
```

912 muss sieben Zeilen `912/… ok` zeigen. In 903, Abschnitt 9: `zeugnio_user_in_company_org`
und `debug_whoami` stehen bei anon auf `f`.

Den Kennzahlen-Zugang braucht PostgREST nicht, also ist kein `reload` nötig. Nötig wäre er nur
für 047, und den macht das Deploy über den Hook `post-migrate`.

### 4. Tunnel-Schlüssel (Dell, PowerShell)

```powershell
ssh-keygen -t ed25519 -f "$HOME\.ssh\id_ed25519_zeugnio_tunnel" -C "zeugnio-tunnel" -N '""'
scp "$HOME\.ssh\id_ed25519_zeugnio_tunnel.pub" www-zeugnio@advisori01.nine.ch:zeugnio-tunnel.pub
ssh www-zeugnio@advisori01.nine.ch
```

Ohne Passphrase (`-N '""'`), damit Claude den Tunnel ohne Rückfrage öffnen kann. Vertretbar ist
das, weil der Schlüssel nur den Tunnel zu Port 5432 öffnet und die Datenbank zusätzlich ein
Passwort verlangt. Geht der Dell verloren: Widerruf unten.

Auf dem Server (Bash) die Zeile **mit den Einschränkungen davor** eintragen:

```bash
printf 'restrict,port-forwarding,permitopen="127.0.0.1:5432",command="/bin/false" %s\n' "$(cat ~/zeugnio-tunnel.pub)" >> ~/.ssh/authorized_keys
rm ~/zeugnio-tunnel.pub
tail -1 ~/.ssh/authorized_keys
exit
```

### 5. SSH-Eintrag (Dell, PowerShell)

Die Datei `config` muss ohne BOM geschrieben werden, darum `-Encoding ascii`:

```powershell
Add-Content -Path "$HOME\.ssh\config" -Encoding ascii -Value @'

Host zeugnio-db
    HostName advisori01.nine.ch
    User www-zeugnio
    IdentityFile ~/.ssh/id_ed25519_zeugnio_tunnel
    IdentitiesOnly yes
    LocalForward 127.0.0.1:15432 127.0.0.1:5432
    ExitOnForwardFailure yes
    ServerAliveInterval 30
'@
```

`zeugnio-db` ist ein eigener Name. Der bestehende Eintrag für `advisori01.nine.ch` mit deinem
normalen Schlüssel greift dafür nicht, und umgekehrt.

### 6. psql für Windows (nur der Client)

Aus dem offiziellen Paket nur `bin`, `lib` und `share` auspacken (das Paket hat etwa 380 MB, das
Herunterladen dauert):

```powershell
New-Item -ItemType Directory -Force "$HOME\tools" | Out-Null
curl.exe -L -o "$HOME\tools\pgsql.zip" https://get.enterprisedb.com/postgresql/postgresql-17.12-1-windows-x64-binaries.zip
tar.exe -xf "$HOME\tools\pgsql.zip" -C "$HOME\tools" pgsql/bin pgsql/lib pgsql/share
Remove-Item "$HOME\tools\pgsql.zip"
& "$HOME\tools\pgsql\bin\psql.exe" --version
```

### 7. Passwort lokal ablegen

```powershell
New-Item -ItemType Directory -Force "$env:APPDATA\postgresql" | Out-Null
notepad "$env:APPDATA\postgresql\pgpass.conf"
```

Eine Zeile eintragen und speichern (`PASSWORT` durch das Passwort aus Schritt 2 ersetzen):

```
127.0.0.1:15432:nmd_zeugnio:zeugnio_auswertung:PASSWORT
```

psql liest die Datei von selbst. Sie liegt in deinem Windows-Profil und ist nur für dein Konto
lesbar.

## Benutzen

Fenster 1, Tunnel offen halten:

```powershell
ssh -N zeugnio-db
```

Fenster 2, abfragen:

```powershell
& "$HOME\tools\pgsql\bin\psql.exe" -h 127.0.0.1 -p 15432 -U zeugnio_auswertung -d nmd_zeugnio -w -c "select * from ueberblick" -x
& "$HOME\tools\pgsql\bin\psql.exe" -h 127.0.0.1 -p 15432 -U zeugnio_auswertung -d nmd_zeugnio -w -c "select * from aktivitaet_pro_woche limit 8"
```

Claude macht dasselbe: Den Tunnel startet es im Hintergrund, `psql` über die Bash.

## Gegenproben nach dem Einrichten

Diese Befehle müssen alle **scheitern**:

```powershell
ssh -i "$HOME\.ssh\id_ed25519_zeugnio_tunnel" -o IdentitiesOnly=yes www-zeugnio@advisori01.nine.ch
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:13011:127.0.0.1:3011 zeugnio-db
& "$HOME\tools\pgsql\bin\psql.exe" -h 127.0.0.1 -p 15432 -U zeugnio_auswertung -d nmd_zeugnio -w -c "select count(*) from public.employees"
```

- Die erste Zeile öffnet keine Shell, die Verbindung schliesst sich sofort.
- Die zweite meldet beim ersten Zugriff auf Port 13011 `administratively prohibited`.
- Die dritte liefert `0`, obwohl es Mitarbeitende gibt.

Falls schon die normale Tunnelzeile `ssh -N zeugnio-db` mit `administratively prohibited`
scheitert, hat nine die Weiterleitung für `www-zeugnio` abgeschaltet. Für `www-data` lief im
Oktober 2026 ein solcher Tunnel für benchmark (SVC-118041), grundsätzlich geht es also. Dann bei
nine nachfragen.

## Widerruf

Sofort sperren, ohne etwas zu löschen:

1. Die Zeile mit `zeugnio-tunnel` aus `~/.ssh/authorized_keys` von `www-zeugnio` löschen.
2. Als `www-data`:

   ```bash
   psql -h localhost -U pgadmin -d nmd_zeugnio -w -X -c 'alter role zeugnio_auswertung nologin'
   ```

Ganz entfernen: Rückbau-Block am Ende von `911_0_auswertung_rolle.sql`.

## Pflege

- **Passwort läuft ab** am Datum `gueltig_bis` aus 911_0. Neu setzen wie in Schritt 2, danach
  911_0 nochmals laufen lassen (setzt das Ablaufdatum ein Jahr weiter).
- **Neue Sicht:** Sie gehört in eine eigene Migration ab 913 mit `create or replace view
  auswertung.…`, und sie muss die drei Regeln im Kopf von 911 einhalten. Danach 912 laufen lassen.
  Das Lesen bekommt die Rolle über das Vorgaberecht automatisch.
- **Sichten nie in `public`:** 901 gibt anon SELECT auf jede View in `public`. Seit 07.12.2026
  bricht 901 ab, wenn dort eine View ohne `security_invoker` liegt.
