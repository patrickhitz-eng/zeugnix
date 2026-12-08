-- ============================================================================
-- zeugnio.ch – Schema auswertung: Kennzahlen ohne Personendaten
-- ----------------------------------------------------------------------------
-- Sichten (Views), die NUR Zählwerte und Zeitreihen über die ganze Plattform
-- liefern. Gelesen werden sie von der Rolle zeugnio_auswertung (911_0), über
-- die Silvan, eigene Skripte und Claude per SSH-Tunnel und psql abfragen
-- (deploy/nine/db-zugang-auswertung.md). Entscheid 07.12.2026.
--
-- REGELN FÜR JEDE SICHT IN DIESEM SCHEMA
--   1. Keine Spalte mit Namen, Mailadresse, Telefon, Adresse, Geburtsdatum,
--      Freitext, Zeugnistext, Token, Hash, IP, Dateipfad oder ID.
--   2. Nur Summen über ALLE Kunden. Keine Aufteilung pro Firma oder
--      Organisation: Bei wenigen Pilotkunden wäre eine solche Zeile ein
--      Einblick in genau eine Firma.
--   3. Kein Firmenname, auch nicht aus deletion_log oder certificate_register.
--   Wer eine Sicht ergänzt, prüft sie gegen diese drei Regeln. 912 prüft
--   Spaltennamen gegen eine Sperrliste, aber nicht den Inhalt.
--
-- WARUM DIE SICHTEN DIE ZEILENSICHERHEIT UMGEHEN DÜRFEN
--
-- Die Sichten gehören der Schreibrolle nmd_zeugnio_rw, der auch die Tabellen
-- gehören. Ohne security_invoker lesen sie mit deren Rechten, also an der
-- Zeilensicherheit vorbei. Das ist hier gewollt: Eine Zählung über alle Firmen
-- geht nur so. Ungefährlich ist es, weil
--   - das Schema auswertung NICHT in db-schemas von PostgREST steht (dort nur
--     public). Über die Daten-API ist es nicht erreichbar.
--   - USAGE auf dem Schema nur zeugnio_auswertung hat, nicht PUBLIC, nicht anon,
--     nicht authenticated, nicht nmd_zeugnio_ro (und damit nicht authenticator).
--   - die Sichten nach den Regeln oben nur Aggregate ausgeben.
-- In public dürfte eine solche Sicht NIE liegen: 901 gibt anon SELECT auf jede
-- View in public. Seit 07.12.2026 bricht 901 darum ab, wenn dort eine View ohne
-- security_invoker liegt.
--
-- AUSFÜHRUNG als nmd_zeugnio, NACH 911_0 (die Rolle muss existieren):
--   psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -X -v ON_ERROR_STOP=1 \
--        -f supabase/911_auswertung.sql
--
-- Idempotent (create or replace). Eine Spalte umbenennen oder entfernen geht mit
-- «create or replace view» nicht; dann die Sicht zuerst mit drop view entfernen.
-- ============================================================================

\set ON_ERROR_STOP on

do $$
begin
  if to_regrole('zeugnio_auswertung') is null then
    raise exception 'Rolle zeugnio_auswertung fehlt. Zuerst 911_0_auswertung_rolle.sql als pgadmin.';
  end if;
end
$$;

create schema if not exists auswertung;
comment on schema auswertung is
  'Kennzahlen ohne Personendaten für zeugnio_auswertung. Nicht über PostgREST erreichbar. Regeln: Kopf von supabase/911_auswertung.sql.';

-- Niemand ausser der Eigentümerin und zeugnio_auswertung.
revoke all on schema auswertung from public;

-- ----------------------------------------------------------------------------
-- ueberblick: eine Zeile mit den Bestandszahlen
-- ----------------------------------------------------------------------------
create or replace view auswertung.ueberblick as
select
  now()                                                                   as stand,
  (select count(*) from public.organizations)                             as organisationen,
  (select count(*) from public.companies)                                 as firmen,
  (select count(*) from public.profiles)                                  as konten,
  (select count(*) from public.organization_members
    where deactivated_at is null)                                         as aktive_mitgliedschaften,
  (select count(*) from public.employees)                                 as mitarbeitende,
  (select count(*) from public.certificates)                              as zeugnisse,
  (select count(*) from public.certificates where status = 'draft')                as zeugnisse_entwurf,
  (select count(*) from public.certificates where status = 'pending_manager')      as zeugnisse_warten_auf_fk,
  (select count(*) from public.certificates where status = 'manager_submitted')    as zeugnisse_fk_abgegeben,
  (select count(*) from public.certificates where status = 'final')                as zeugnisse_versiegelt,
  (select count(*) from public.certificates where status::text = 'revoked')        as zeugnisse_widerrufen,
  (select count(*) from public.certificates where archived_at is not null)         as zeugnisse_archiviert,
  (select count(*) from public.manager_invitations)                       as fk_einladungen,
  (select count(*) from public.certificate_signoffs)                      as freigabe_anfragen,
  (select count(*) from public.verifications)                             as echtheitspruefungen,
  (select count(*) from public.terms_acceptances)                         as agb_zustimmungen;

comment on view auswertung.ueberblick is 'Bestandszahlen über die ganze Plattform, eine Zeile.';

-- ----------------------------------------------------------------------------
-- aktivitaet_pro_woche: was ist pro ISO-Woche passiert
-- ----------------------------------------------------------------------------
create or replace view auswertung.aktivitaet_pro_woche as
with ereignis as (
  select date_trunc('week', created_at)::date as woche, 'zeugnis_erstellt'   as art from public.certificates
  union all
  select date_trunc('week', finalized_at)::date,        'zeugnis_versiegelt'        from public.certificates where finalized_at is not null
  union all
  select date_trunc('week', created_at)::date,          'fk_eingeladen'             from public.manager_invitations
  union all
  select date_trunc('week', submitted_at)::date,        'fk_abgegeben'              from public.manager_invitations where submitted_at is not null
  union all
  select date_trunc('week', created_at)::date,          'echtheitspruefung'         from public.verifications
  union all
  select date_trunc('week', created_at)::date,          'konto_neu'                 from public.profiles
  union all
  select date_trunc('week', created_at)::date,          'firma_neu'                 from public.companies
)
select woche,
       count(*) filter (where art = 'zeugnis_erstellt')   as zeugnisse_erstellt,
       count(*) filter (where art = 'zeugnis_versiegelt') as zeugnisse_versiegelt,
       count(*) filter (where art = 'fk_eingeladen')      as fk_eingeladen,
       count(*) filter (where art = 'fk_abgegeben')       as fk_abgegeben,
       count(*) filter (where art = 'echtheitspruefung')  as echtheitspruefungen,
       count(*) filter (where art = 'konto_neu')          as konten_neu,
       count(*) filter (where art = 'firma_neu')          as firmen_neu
  from ereignis
 group by woche
 order by woche desc;

comment on view auswertung.aktivitaet_pro_woche is 'Ereignisse pro Woche (Montag), neueste zuerst.';

-- ----------------------------------------------------------------------------
-- fk_durchlauf: Einladung an die Führungskraft bis zur Abgabe
-- ----------------------------------------------------------------------------
create or replace view auswertung.fk_durchlauf as
select
  count(*)                                                     as einladungen,
  count(*) filter (where viewed_at is not null)                as geoeffnet,
  count(*) filter (where submitted_at is not null)             as abgegeben,
  count(*) filter (where submitted_at is null and expires_at < now()) as abgelaufen_ohne_abgabe,
  round((percentile_cont(0.5) within group (
          order by extract(epoch from submitted_at - created_at) / 3600.0)
        filter (where submitted_at is not null))::numeric, 1) as median_stunden_bis_abgabe
from public.manager_invitations;

comment on view auswertung.fk_durchlauf is 'Trichter der Führungskräfte-Einladungen über alle Firmen.';

-- ----------------------------------------------------------------------------
-- bewertungen_verteilung: welche Noten werden vergeben, pro Kategorie
-- ----------------------------------------------------------------------------
-- Nur Kategorie (feste Liste aus den Bausteinen) und Note, kein Freitext, kein
-- Bezug zu Zeugnis oder Person.
create or replace view auswertung.bewertungen_verteilung as
select category                          as kategorie,
       rating::text                      as note,
       count(*)                          as anzahl,
       count(*) filter (where free_text is not null and free_text <> '') as mit_freiem_zusatz
  from public.evaluations
 group by category, rating
 order by category, rating;

comment on view auswertung.bewertungen_verteilung is 'Notenverteilung je Kategorie; mit_freiem_zusatz zählt nur, zeigt nichts.';

-- ----------------------------------------------------------------------------
-- bausteine: Bestand und Nutzung der Satzbausteine
-- ----------------------------------------------------------------------------
create or replace view auswertung.bausteine as
select pb.category                       as kategorie,
       pb.rating::text                   as note,
       count(*) filter (where pb.active) as aktiv,
       count(*) filter (where not pb.active) as inaktiv,
       coalesce(sum(n.verwendet), 0)     as verwendet
  from public.phrase_blocks pb
  left join (select selected_phrase_id, count(*) as verwendet
               from public.evaluations
              where selected_phrase_id is not null
              group by selected_phrase_id) n on n.selected_phrase_id = pb.id
 group by pb.category, pb.rating
 order by pb.category, pb.rating;

comment on view auswertung.bausteine is 'Bausteine je Kategorie und Note: Bestand und wie oft gewählt.';

-- ----------------------------------------------------------------------------
-- anmeldungen: Lage der eigenen Anmeldung (906/910)
-- ----------------------------------------------------------------------------
-- auth.login_requests hält nur 24 Stunden (auth_cleanup), auth.sessions nur
-- laufende Sitzungen (14 Tage, 910). Eine längere Zeitreihe gibt es darum
-- nicht; dafür ist aktivitaet_pro_woche.konten_neu da.
create or replace view auswertung.anmeldungen as
select
  (select count(*) from auth.login_requests where created_at > now() - interval '24 hours') as angefordert_24h,
  (select count(*) from auth.login_requests where used_at   > now() - interval '24 hours') as eingeloest_24h,
  (select count(*) from auth.login_requests
    where created_at > now() - interval '24 hours' and attempts >= 5)                      as gesperrt_24h,
  (select count(*) from auth.sessions where expires_at > now())                            as aktive_sitzungen,
  (select count(distinct user_id) from auth.sessions where expires_at > now())             as konten_mit_sitzung,
  (select count(*) from auth.sessions where created_at > now() - interval '7 days')        as neue_sitzungen_7d;

comment on view auswertung.anmeldungen is 'Anmeldungen der letzten 24 h und laufende Sitzungen; keine Adressen.';

-- ----------------------------------------------------------------------------
-- rate_limit_lage: wird gebremst, und wo?
-- ----------------------------------------------------------------------------
-- Der Schlüssel enthält nach dem Präfix eine IP, eine Benutzer-ID oder einen
-- HMAC der Mailadresse (lib/auth/anfordern.ts, app/api/**). Ausgegeben wird nur
-- das Präfix: das erste Wort, bei auth:* dazu die nächsten zwei Wörter, wenn
-- sie aus der festen Liste stammen. Alles andere wird «sonstige».
create or replace view auswertung.rate_limit_lage as
with k as (
  select case
           when split_part(key, ':', 1) = 'auth' then
             concat_ws(':', 'auth',
               case when split_part(key, ':', 2) in ('anfordern', 'einloesen', 'code')
                    then split_part(key, ':', 2) end,
               case when split_part(key, ':', 3) in ('ip', 'mail', 'global')
                    then split_part(key, ':', 3) end)
           when split_part(key, ':', 1) ~ '^[a-z][a-z-]{1,30}$' then split_part(key, ':', 1)
           else 'sonstige'
         end as art,
         window_start, hits
    from public.rate_limit_counters
   where window_start > now() - interval '24 hours'
)
select art,
       count(*)    as zaehler,
       sum(hits)   as treffer,
       max(hits)   as hoechster_zaehler,
       max(window_start) as letztes_fenster
  from k
 group by art
 order by treffer desc;

comment on view auswertung.rate_limit_lage is 'Rate-Limit-Zähler der letzten 24 h je Art, ohne Schlüssel.';

-- ----------------------------------------------------------------------------
-- loeschungen: wie viel wurde gelöscht (036), pro Monat
-- ----------------------------------------------------------------------------
create or replace view auswertung.loeschungen as
select date_trunc('month', deleted_at)::date as monat,
       scope                                 as umfang,
       count(*)                              as vorgaenge,
       sum(employees_deleted)                as mitarbeitende,
       sum(certificates_deleted)             as zeugnisse,
       sum(certificates_registered)          as im_register
  from public.deletion_log
 group by 1, 2
 order by 1 desc, 2;

comment on view auswertung.loeschungen is 'Löschvorgänge pro Monat und Umfang, ohne Firmennamen.';

-- ----------------------------------------------------------------------------
-- Rechte
-- ----------------------------------------------------------------------------
grant usage on schema auswertung to zeugnio_auswertung;
grant select on all tables in schema auswertung to zeugnio_auswertung;
-- Neue Sichten in diesem Schema bekommt die Rolle automatisch. Das ist bequem
-- UND der Grund, warum die Regeln oben für jede neue Sicht gelten.
alter default privileges in schema auswertung grant select on tables to zeugnio_auswertung;

-- Falls nines Vorgaberecht (SELECT für nmd_zeugnio_ro) auch hier greift: weg
-- damit. Ohne USAGE auf dem Schema käme _ro zwar ohnehin nicht heran, aber die
-- Rechteliste soll zeigen, was gemeint ist.
do $$
declare
  r record;
begin
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'auswertung' and c.relkind in ('v', 'r', 'm')
  loop
    execute format('revoke all on auswertung.%I from public', r.relname);
    if to_regrole('nmd_zeugnio_ro') is not null then
      execute format('revoke all on auswertung.%I from nmd_zeugnio_ro', r.relname);
    end if;
    begin
      execute format('revoke all on auswertung.%I from anon, authenticated, service_role', r.relname);
    exception when undefined_object then null;  -- Rollen fehlen (lokale Wegwerf-DB)
    end;
  end loop;
end
$$;

-- schema_migrations (scripts/migrate.mjs) hat keine Zeilensicherheit, und nines
-- Vorgaberecht gibt nmd_zeugnio_ro SELECT darauf. Damit läsen authenticator und
-- zeugnio_auswertung die Liste der eingespielten Dateien. Harmlos, aber
-- unnötig; 912 verlangt, dass zeugnio_auswertung in public nichts sieht.
do $$
begin
  if to_regclass('public.schema_migrations') is not null and to_regrole('nmd_zeugnio_ro') is not null then
    revoke all on public.schema_migrations from nmd_zeugnio_ro;
  end if;
end
$$;

\echo
\echo '== Sichten in auswertung und wer sie lesen darf (erwartet: nur Eigentümerin und zeugnio_auswertung)'
select c.relname as sicht, pg_get_userbyid(c.relowner) as eigentuemerin, c.relacl as rechte
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'auswertung'
 order by 1;

\echo 'Nächster Schritt: 912_auswertung_verify.sql als nmd_zeugnio.'
