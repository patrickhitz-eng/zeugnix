-- ============================================================================
-- zeugnio.ch – Leserolle für Kennzahlen (eigene Tools, Skripte, Claude)
-- ----------------------------------------------------------------------------
-- Legt die Rolle zeugnio_auswertung an. Sie darf sich anmelden und NUR die
-- Sichten im Schema auswertung lesen (911_auswertung.sql). Diese Sichten zeigen
-- Zählwerte, keine Personendaten. Entscheid Silvan 07.12.2026: Der Zugang für
-- eigene Tools und Claude bekommt nur Kennzahlen, technisch erzwungen.
--
-- REIHENFOLGE
--   1. diese Datei als pgadmin           (Rolle anlegen, nur pgadmin darf das)
--   2. Passwort setzen: \password zeugnio_auswertung   (als pgadmin)
--   3. 911_auswertung.sql als nmd_zeugnio (Schema, Sichten, GRANT)
--   4. 912_auswertung_verify.sql als nmd_zeugnio (Gegenprobe)
--   Ablauf und SSH-Tunnel: deploy/nine/db-zugang-auswertung.md
--
-- AUSFÜHRUNG als pgadmin, im Konto www-data (Zugang in ~/.pg_credentials):
--
--   psql -h localhost -U pgadmin -d nmd_zeugnio -w -X \
--        -v ON_ERROR_STOP=1 -v app=nmd_zeugnio -f 911_0_auswertung_rolle.sql
--
-- WIE DIE ROLLE AN CONNECT KOMMT, UND WAS SIE DABEI MITERBT
--
-- PUBLIC hat auf nmd_zeugnio kein CONNECT, direkt vergeben kann es nur nines
-- Rolle nmd (900_0, Punkt 2). Wie authenticator bekommt die Rolle CONNECT über
-- eine ERBENDE Mitgliedschaft in nmd_zeugnio_ro. Damit erbt sie auch nines
-- Vorgabe-SELECT auf die Tabellen in public. Das ist folgenlos:
--   - Für sie gilt die Zeilensicherheit (sie ist nicht Eigentümerin, kein
--     BYPASSRLS), und keine Regel nennt sie. Die Regeln ohne «to …» hängen an
--     auth.uid() bzw. auth.role() = 'authenticated'; ohne JWT sind beide NULL.
--     Ergebnis: 0 Zeilen auf jeder Tabelle. 912 prüft das Tabelle für Tabelle.
--   - Auf auth.* hat sie kein Recht (906 entzieht es allen ausser der
--     Eigentümerin).
-- Sie wird NIE Mitglied von service_role, authenticated oder anon.
--
-- SCHREIBSCHUTZ kommt aus den RECHTEN: Die Rolle hat kein CREATE auf einem
-- Schema, kein TEMP (nine hat es PUBLIC entzogen), kein INSERT/UPDATE/DELETE
-- und kein EXECUTE auf den RPCs. 912 Abschnitt 4c prüft das mit acht Proben.
--
-- HÄRTUNG (Rolleneinstellungen, gelten bei jeder Anmeldung)
--   default_transaction_read_only  zweite Linie; die Rolle KANN es in ihrer
--                                  Sitzung selbst ausschalten (lokal geprüft
--                                  07.12.2026), darum nie allein darauf bauen
--   statement_timeout 15s          eine schwere Abfrage blockiert die App nicht
--   idle_in_transaction 60s        vergessene offene Transaktion wird beendet
--   search_path auswertung         «select * from ueberblick» genügt
--   CONNECTION LIMIT 2             nicht mehr als zwei Sitzungen gleichzeitig
--   VALID UNTIL +1 Jahr            Passwort läuft ab und muss neu gesetzt werden
--
-- Idempotent. Rückbau am Ende der Datei.
-- ============================================================================

\set ON_ERROR_STOP on

\if :{?app}
\else
  \echo 'Abbruch: Variable app fehlt. Aufruf mit -v app=nmd_zeugnio'
  do $$ begin raise exception 'Variable app fehlt'; end $$;
\endif

\set app_rw :app '_rw'
\set app_ro :app '_ro'

-- ----------------------------------------------------------------------------
-- 0) Vorprüfung
-- ----------------------------------------------------------------------------
select :'app_rw'::regrole as schreibrolle, :'app_ro'::regrole as leserolle;

do $$
begin
  if not (select rolcreaterole from pg_roles where rolname = current_user) then
    raise exception 'Diese Datei läuft als pgadmin. Angemeldet ist %, und diese Rolle darf keine Rollen anlegen.',
                    current_user;
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 1) Rolle
-- ----------------------------------------------------------------------------
-- INHERIT (Vorgabe), weil CONNECT nur geerbt ankommt. Kein Passwort hier:
-- es gehört nicht in eine Datei im Repository. Danach \password.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'zeugnio_auswertung') then
    create role zeugnio_auswertung login inherit
      nosuperuser nocreatedb nocreaterole noreplication nobypassrls
      connection limit 2;
  end if;
end
$$;

-- Passwort-Ablauf: ein Jahr ab heute. Läuft er ab, scheitert die Anmeldung mit
-- «password authentication failed»; neu setzen mit \password und diese Zeile
-- nochmals laufen lassen.
do $$
begin
  execute format('alter role zeugnio_auswertung valid until %L',
                 to_char(now() + interval '1 year', 'YYYY-MM-DD'));
end
$$;

alter role zeugnio_auswertung set default_transaction_read_only = on;
alter role zeugnio_auswertung set statement_timeout = '15s';
alter role zeugnio_auswertung set idle_in_transaction_session_timeout = '60s';
alter role zeugnio_auswertung set search_path = auswertung;

-- ----------------------------------------------------------------------------
-- 2) CONNECT über die Leserolle (erben ja, wechseln nein)
-- ----------------------------------------------------------------------------
grant :"app_ro" to zeugnio_auswertung with inherit true, set false;

-- ----------------------------------------------------------------------------
-- 3) Die Schreibrolle darf in sie wechseln (nur für die Gegenprobe in 912)
-- ----------------------------------------------------------------------------
-- Ohne INHERIT: die Schreibrolle bekommt dadurch kein Recht dazu. Mit SET kann
-- 912 per «set local role zeugnio_auswertung» prüfen, was die Rolle sieht,
-- ohne dass dafür jemand ihr Passwort braucht.
grant zeugnio_auswertung to :"app_rw" with inherit false, set true;

-- ----------------------------------------------------------------------------
-- 4) Ergebnis
-- ----------------------------------------------------------------------------
\echo
\echo '== Rolle (erwartet: login t, alle Sonderrechte f, Limit 2, Ablauf in einem Jahr)'
select rolname, rolcanlogin as login, rolinherit as erbt, rolsuper, rolbypassrls,
       rolcreaterole, rolconnlimit as limit, rolvaliduntil::date as gueltig_bis
  from pg_roles where rolname = 'zeugnio_auswertung';

\echo '== Einstellungen'
select unnest(setconfig) as einstellung
  from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
 where r.rolname = 'zeugnio_auswertung';

\echo '== Mitgliedschaften (erwartet: nur _ro mit erbt=t/wechseln=f; _rw in ihr mit erbt=f/wechseln=t)'
select u.rolname as mitglied, r.rolname as in_rolle, m.inherit_option as erbt, m.set_option as wechseln
  from pg_auth_members m
  join pg_roles r on r.oid = m.roleid
  join pg_roles u on u.oid = m.member
 where (u.rolname = 'zeugnio_auswertung' or r.rolname = 'zeugnio_auswertung')
   and u.rolname <> current_user
 order by 1, 2;

\echo '== Darf sich verbinden? (muss t sein)'
select has_database_privilege('zeugnio_auswertung', current_database(), 'CONNECT') as connect;

\echo
\echo 'Nächster Schritt: \\password zeugnio_auswertung, danach 911_auswertung.sql als nmd_zeugnio.'

-- ----------------------------------------------------------------------------
-- RÜCKBAU (nicht automatisch; bei Bedarf von Hand, in dieser Reihenfolge)
-- ----------------------------------------------------------------------------
-- Sofort sperren, ohne etwas zu löschen (als pgadmin):
--   alter role zeugnio_auswertung nologin;
--   select pg_terminate_backend(pid) from pg_stat_activity where usename = 'zeugnio_auswertung';
-- Ganz entfernen: zuerst als nmd_zeugnio
--   revoke all on all tables in schema auswertung from zeugnio_auswertung;
--   revoke usage on schema auswertung from zeugnio_auswertung;
--   alter default privileges in schema auswertung revoke select on tables from zeugnio_auswertung;
-- dann als pgadmin
--   drop role zeugnio_auswertung;
