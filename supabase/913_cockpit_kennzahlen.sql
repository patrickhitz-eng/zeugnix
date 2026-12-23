-- ============================================================================
-- zeugnio.ch – Kennzahlen fürs Produkt-Cockpit, Anmeldungen pro Tag
-- ----------------------------------------------------------------------------
-- Läuft NUR auf advisori01, von Hand, NACH 906 (auth.sessions) und 036
-- (certificate_register, deletion_log). Wie alle Dateien ab 900 spielt
-- scripts/migrate.mjs sie nicht automatisch ein.
--
-- ZWECK
--
-- Das Produkt-Cockpit fragt zeugnio über GET /internal/metrics nach
-- Zählwerten (Entwurf docs/superpowers/specs/2026-12-23-cockpit-zahlen-design.md,
-- Abschnitte 5.1 bis 5.3). Die Middleware (`lib/cockpit/metrics-response.ts`)
-- ruft über PostgREST nur public.cockpit_kennzahlen() auf. Die Funktion zählt
-- in der Datenbank und gibt nur Zahlen und Tage zurück: keinen Namen, keine
-- Adresse, keinen Firmennamen, keine ID, keinen Hash und keine Zahl pro Firma
-- oder Organisation.
--
--  1. auth.anmeldungen_pro_tag: pro Kalendertag in Zürich die Zahl der
--     Anmeldungen. Sitzungen löscht auth_cleanup() nach 14 Tagen (910); ohne
--     diese Tabelle gäbe es keine fortlaufende Zahl der Anmeldungen.
--  2. Trigger trg_zaehle_anmeldung: Jede neue Zeile in auth.sessions zählt
--     ihren Tag um eins hoch. auth.open_session (906) bleibt unverändert.
--     Scheitert das Zählen, fängt die Trigger-Funktion den Fehler ab und
--     schreibt nur eine Warnung ins Datenbank-Log. Eine Anmeldung scheitert
--     nie an der Zählung.
--  3. Einmaliges Nachzählen der laufenden Sitzungen (höchstens 14 Tage zurück),
--     nur solange die Tabelle leer ist. Davor gibt es keinen Verlauf.
--  4. public.cockpit_kennzahlen(): Zähler, Tagesreihen der letzten 30 Tage und
--     Zusatzzahlen als JSON. Ausführen darf sie nur service_role.
--
-- WARUM EINE DATEI AB 900
--
-- Sie fasst das Schema auth an, und das legt erst 900_nine_bootstrap.sql an.
-- Die Migrationen unter 900 laufen auf einer frischen Datenbank aber VOR den
-- Dateien ab 900. 911_0, 911 und 912 belegt PR #144 (Schema auswertung).
-- Die Tagestabelle liegt in auth und nicht in public: In public bekäme sie über
-- 901_nine_rechte.sql und die Vorgaberechte Rechte für anon und authenticated.
--
-- AUSFÜHRUNG als nmd_zeugnio (wie 906 und 910):
--
--   psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -X -v ON_ERROR_STOP=1 -f supabase/913_cockpit_kennzahlen.sql
--
-- PFLICHT danach: PostgREST neu laden, sonst kennt es die neue Funktion nicht
-- (db-channel-enabled = false, 404 auf /rpc/cockpit_kennzahlen):
--
--   systemctl --user reload postgrest
--
-- Idempotent: Ein zweiter Lauf ersetzt Funktionen und Trigger und zählt nichts
-- doppelt, weil das Nachzählen nur bei leerer Tabelle läuft. Alles steht in
-- einer Transaktion: Bricht etwas ab, ist nichts eingespielt.
--
-- RÜCKWEG: Ohne COCKPIT_TOKEN in der Anwendung ist /internal/metrics zu.
-- Funktion und Tabelle schaden nicht. Den Trigger allein schaltet aus, ohne
-- Leser oder die Sicherung aufzuhalten (SHARE ROW EXCLUSIVE statt ACCESS EXCLUSIVE):
--   set lock_timeout = '5s';
--   alter table auth.sessions disable trigger trg_zaehle_anmeldung;
-- Wieder ein mit «enable trigger». Ablauf: deploy/nine/cockpit-zahlen.md.
--
-- Test: scripts/test-cockpit-kennzahlen.sql gegen eine Wegwerf-Datenbank.
-- ============================================================================

\set ON_ERROR_STOP on

begin;
-- Ein wartendes DDL-Lock auf auth.sessions staute jede Anmeldung dahinter; bei «lock timeout» die Datei einfach erneut ausführen.
set local lock_timeout = '5s';

-- ----------------------------------------------------------------------------
-- 0) Voraussetzungen
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regclass('auth.sessions') is null then
    raise exception '913: auth.sessions fehlt. Zuerst 906_auth_eigen.sql.';
  end if;
  if to_regclass('public.certificate_register') is null or to_regclass('public.deletion_log') is null then
    raise exception '913: Prüfregister oder Löschprotokoll fehlt (Migration 036). Zuerst scripts/migrate.mjs.';
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 1) Anmeldungen pro Tag
-- ----------------------------------------------------------------------------
-- Eine Zeile pro Kalendertag in Europe/Zurich. Kein Bezug zu einer Person.
create table if not exists auth.anmeldungen_pro_tag (
  tag    date primary key,
  anzahl bigint not null check (anzahl >= 0)
);

-- Rechte wie auth.sessions: niemand ausser der Eigentümerin. Gelesen wird nur
-- über public.cockpit_kennzahlen() (security definer).
revoke all on auth.anmeldungen_pro_tag from public, anon, authenticated, service_role;

comment on table auth.anmeldungen_pro_tag is
  'Anmeldungen pro Kalendertag in Europe/Zurich (913), gezählt vom Trigger '
  'trg_zaehle_anmeldung auf auth.sessions. Keine Personendaten, nie gelöscht. '
  'Gelesen nur über public.cockpit_kennzahlen().';

-- ----------------------------------------------------------------------------
-- 2) Trigger: jede neue Sitzung zählt ihren Tag
-- ----------------------------------------------------------------------------
-- Der innere Block mit EXCEPTION ist eine eigene Untertransaktion. Scheitert
-- das Zählen (Tabelle fehlt, Rechte, Sperre, was auch immer), wird nur sie
-- zurückgerollt; die Sitzung selbst bleibt, die Anmeldung gelingt. Die Warnung
-- nennt nur den Fehlercode, keine Daten.
-- Wartet das Zählen länger als 500 ms auf eine Sperre (lock_timeout, SQLSTATE 55P03), fängt derselbe Block das ab: Die Anmeldung läuft ungezählt weiter.
create or replace function auth.zaehle_anmeldung()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, auth
set lock_timeout = '500ms'
as $$
begin
  begin
    insert into auth.anmeldungen_pro_tag (tag, anzahl)
    values ((new.created_at at time zone 'Europe/Zurich')::date, 1)
    on conflict (tag) do update set anzahl = anmeldungen_pro_tag.anzahl + 1;
  exception when others then
    raise warning 'cockpit: Anmeldung nicht gezaehlt (SQLSTATE %)', sqlstate;
  end;
  return null;
end
$$;

revoke all on function auth.zaehle_anmeldung() from public, anon, authenticated, service_role;

-- Kein «drop trigger»: Das nimmt ACCESS EXCLUSIVE und blockiert beim zweiten Lauf
-- auch das Lesen der Sitzungen. «create or replace trigger» (PostgreSQL ab 14)
-- nimmt nur SHARE ROW EXCLUSIVE, was neue Zeilen bis zum Commit trotzdem sperrt.
create or replace trigger trg_zaehle_anmeldung
  after insert on auth.sessions
  for each row execute function auth.zaehle_anmeldung();

-- ----------------------------------------------------------------------------
-- 3) Nachzählen der laufenden Sitzungen, nur bei leerer Tabelle
-- ----------------------------------------------------------------------------
-- CREATE OR REPLACE TRIGGER sperrt auth.sessions bis zum Ende dieser Transaktion gegen
-- neue Zeilen. Zwischen Trigger und Nachzählen kommt darum keine Anmeldung
-- durch, die doppelt oder gar nicht gezählt würde. Bei einem zweiten Lauf ist
-- die Tabelle nicht mehr leer, und es wird nichts nachgezählt.
insert into auth.anmeldungen_pro_tag (tag, anzahl)
select (s.created_at at time zone 'Europe/Zurich')::date, count(*)
  from auth.sessions s
 where not exists (select 1 from auth.anmeldungen_pro_tag)
 group by 1;

-- ----------------------------------------------------------------------------
-- 4) Die Zählfunktion
-- ----------------------------------------------------------------------------
-- Zähler (steigen nur, das Cockpit bildet Differenzen):
--   items    ausgestellte Zeugnisse: certificates mit Status final oder revoked,
--            dazu alle Einträge im Prüfregister (gelöschte ausgestellte, 036)
--   accounts Konten: profiles, dazu gelöschte Konten (deletion_log, scope account)
--   logins   Summe von auth.anmeldungen_pro_tag
-- Tagesreihen: heute und die 29 Tage davor in Europe/Zurich, aufsteigend, ohne
-- leere Tage, je [Tag 'YYYY-MM-DD', Anzahl]. items nach finalized_at, accounts
-- nach profiles.created_at, logins aus der Tagestabelle.
-- Zusatzzahlen sind Bestand und dürfen sinken; Definitionen wie
-- auswertung.ueberblick in PR #144, wo es sie dort gibt. widerrufen zählt
-- anders als dort auch gelöschte widerrufene Zeugnisse im Register mit.
--
-- Status immer als status::text (wie 911 in PR #144): Ein Vergleich mit einem
-- Wert, den das Enum nicht kennt, bräche sonst mit einem Fehler ab, statt 0 zu
-- zählen.
create or replace function public.cockpit_kennzahlen()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  with
  heute as (
    select (now() at time zone 'Europe/Zurich')::date as tag
  ),
  zeugnisse as (
    select count(*) filter (where status::text in ('final', 'revoked'))  as ausgestellt,
           count(*) filter (where status::text = 'revoked')              as widerrufen,
           count(*) filter (where status::text = 'draft')                as entwurf,
           count(*) filter (where status::text = 'pending_manager')      as bei_vorgesetzten,
           count(*) filter (where status::text = 'manager_submitted')    as bewertung_eingegangen
      from public.certificates
  ),
  register as (
    select count(*)                                   as alle,
           count(*) filter (where status = 'revoked') as widerrufen
      from public.certificate_register
  ),
  ausgestellt_pro_tag as (
    select (z.finalized_at at time zone 'Europe/Zurich')::date as tag, count(*) as n
      from (select finalized_at from public.certificates where status::text in ('final', 'revoked')
            union all
            select finalized_at from public.certificate_register) z
     where z.finalized_at is not null
     group by 1
  ),
  konten_pro_tag as (
    select (p.created_at at time zone 'Europe/Zurich')::date as tag, count(*) as n
      from public.profiles p
     group by 1
  ),
  logins_pro_tag as (
    select a.tag, a.anzahl as n
      from auth.anmeldungen_pro_tag a
     where a.anzahl > 0
  )
  select jsonb_build_object(
    'counters', jsonb_build_object(
      'items',    z.ausgestellt + r.alle,
      'accounts', (select count(*) from public.profiles)
                  + (select count(*) from public.deletion_log where scope = 'account'),
      'logins',   (select coalesce(sum(anzahl), 0) from auth.anmeldungen_pro_tag)
    ),
    'daily', jsonb_build_object(
      'items',    (select coalesce(jsonb_agg(jsonb_build_array(to_char(t.tag, 'YYYY-MM-DD'), t.n) order by t.tag), '[]'::jsonb)
                     from ausgestellt_pro_tag t where t.tag between h.tag - 29 and h.tag),
      'accounts', (select coalesce(jsonb_agg(jsonb_build_array(to_char(t.tag, 'YYYY-MM-DD'), t.n) order by t.tag), '[]'::jsonb)
                     from konten_pro_tag t where t.tag between h.tag - 29 and h.tag),
      'logins',   (select coalesce(jsonb_agg(jsonb_build_array(to_char(t.tag, 'YYYY-MM-DD'), t.n) order by t.tag), '[]'::jsonb)
                     from logins_pro_tag t where t.tag between h.tag - 29 and h.tag)
    ),
    'extras', jsonb_build_object(
      'organisationen',        (select count(*) from public.organizations),
      'firmen',                (select count(*) from public.companies),
      'entwurf',               z.entwurf,
      'bei_vorgesetzten',      z.bei_vorgesetzten,
      'bewertung_eingegangen', z.bewertung_eingegangen,
      'widerrufen',            z.widerrufen + r.widerrufen,
      'einladungen',           (select count(*) from public.manager_invitations),
      'einladungen_abgegeben', (select count(*) from public.manager_invitations where submitted_at is not null),
      'echtheitspruefungen',   (select count(*) from public.verifications),
      'aktive_konten_7_tage',  (select count(*) from auth.users where last_sign_in_at >= now() - interval '7 days')
    )
  )
  from heute h, zeugnisse z, register r;
$$;

-- Neue Funktionen sind in PostgreSQL für PUBLIC ausführbar. Ohne diesen Entzug
-- könnte jeder Browser über /rpc/cockpit_kennzahlen die Zahlen abfragen.
revoke all on function public.cockpit_kennzahlen() from public, anon, authenticated;
grant execute on function public.cockpit_kennzahlen() to service_role;

comment on function public.cockpit_kennzahlen() is
  'Produkt-Cockpit (913): Zähler, Tagesreihen (30 Tage, Europe/Zurich) und Zusatzzahlen '
  'über die ganze Plattform, nur Zahlen und Tage. Entwurf '
  'docs/superpowers/specs/2026-12-23-cockpit-zahlen-design.md. Nur service_role.';

commit;

-- ----------------------------------------------------------------------------
-- Fertig. Nächster Schritt: systemctl --user reload postgrest
-- ----------------------------------------------------------------------------
