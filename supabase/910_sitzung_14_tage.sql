-- ============================================================================
-- zeugnio.ch – Sitzungen gelten 14 Tage fest ab der Anmeldung
-- ----------------------------------------------------------------------------
-- Läuft NUR auf advisori01, von Hand, NACH 906. Wie alle Dateien ab 900 spielt
-- scripts/migrate.mjs sie nicht automatisch ein.
--
-- PROBLEM
--
-- Sicherheitstest 24.11.2026 (docs/sicherheitstest-2026-11-24.md, Abschnitt 3):
-- Eine Sitzung galt 30 Tage, und auth_session_user (906) verlängerte sie bei
-- Nutzung höchstens einmal am Tag wieder auf volle 30 Tage. Wer zeugnio
-- mindestens einmal im Monat öffnete, blieb also für immer angemeldet. Ein
-- gestohlenes Cookie oder ein vergessenes Gerät blieb ebenso lange nutzbar.
--
-- LÖSUNG (Entscheid Silvan 30.11.2026)
--
-- Eine Sitzung gilt 14 Tage ab der Anmeldung, egal wie aktiv jemand ist.
-- Danach braucht es einen neuen Code oder Link per Mail.
--
--  1. auth.session_ttl() liefert 14 statt 30 Tage. Neue Sitzungen bekommen
--     damit in auth.open_session (906) expires_at = Anmeldung + 14 Tage.
--  2. auth_session_user verlängert nicht mehr. Es gilt nur, wer innerhalb von
--     expires_at UND innerhalb von 14 Tagen ab created_at liegt. Die zweite
--     Bedingung prüft die Grenze ein zweites Mal in der Datenbank selbst, auch
--     wenn eine Zeile ein zu spätes expires_at trägt.
--     Signatur und Rückgabe bleiben wie in 906 (user_id, email, renewed);
--     renewed ist jetzt immer false. So braucht PostgREST kein Neuladen, und
--     die Anwendung vor und nach dem Deploy versteht die Antwort.
--  3. Bestehende Sitzungen werden einmalig auf created_at + 14 Tage gekappt.
--     Wer sich vor mehr als 14 Tagen angemeldet hat, muss sich bei der
--     nächsten Anfrage neu anmelden. Die Middleware löscht dann das Cookie und
--     führt zur Anmeldung. Die Zahl steht im Probelauf (abgemeldet_ab_sofort;
--     zu_kappen zählt alle Zeilen mit zu spätem Ende, auch abgelaufene).
--  4. auth_cleanup (nächtlich) löscht auch Sitzungen, die älter als 14 Tage
--     sind, nicht nur abgelaufene. Eine Verlängerung nach der alten Regel, die
--     genau während des Laufs von 910 noch durchkommt, bleibt so nicht bis zu
--     30 Tage liegen. Gelten kann sie ohnehin nicht mehr (Punkt 2).
--
-- Gegenstück in der Anwendung: SESSION_TTL_SECONDS in lib/auth/config.ts
-- (Max-Age des Cookies). test:auth prüft, dass beide 14 Tage sagen.
--
-- REIHENFOLGE: zuerst der Deploy des Merges, gleich danach diese Datei, dann
-- die Gegenprobe 907 (Befehle unten). Die Datei liegt erst nach dem Deploy in
-- ~/zeugnio/current. Beide Zwischenstände sind unschädlich:
--  - Neue Anwendung, alte Datenbank (die Minuten zwischen Deploy und 910): Neue
--    Anmeldungen bekommen ein Cookie für 14 Tage, das nie erneuert wird.
--    Bestehende Cookies leben mit ihrem alten Max-Age weiter, und die alte
--    Funktion verlängert die Zeile noch. Das ist die Regel von vorher, mehr
--    nicht. Sie endet mit dem Lauf von 910, darum 910 nicht liegen lassen.
--  - Alte Anwendung, neue Datenbank: Das Cookie lebt 30 Tage, die Sitzung
--    endet nach 14. Bei der ersten Anfrage danach löscht die Middleware das
--    Cookie.
--
-- RÜCKWEG
--
-- Beides zusammen zurücknehmen: den App-Commit dieser Änderung (Max-Age
-- 30 Tage, Erneuerung des Cookies in middleware.ts, renewed in
-- lib/auth/store.ts) und 906 erneut ausführen (idempotent; setzt
-- session_ttl, auth_session_user und auth_cleanup auf den alten Stand). Nur
-- 906 allein ergibt einen Mischzustand: Die Datenbank verlängert wieder, das
-- Cookie endet aber nach 14 Tagen. Darum 906 nach dieser Datei NICHT aus
-- Versehen wiederholen.
--
-- AUSFÜHRUNG
--
-- Auf advisori01 als www-zeugnio, nach dem Deploy des Merges (dann liegt die
-- Datei in ~/zeugnio/current), zuerst als PROBELAUF:
--
--   cd ~/zeugnio/current
--   psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -v ON_ERROR_STOP=1 -f supabase/910_sitzung_14_tage.sql
--
-- Ohne -v ausfuehren=1 rollt die Datei am Ende zurück und zeigt nur, was sie
-- täte. Mit Ausführen:
--
--   psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -v ON_ERROR_STOP=1 -v ausfuehren=1 -f supabase/910_sitzung_14_tage.sql
--
-- Danach die Gegenprobe. Sie muss «Stand 910 (14 Tage fest)» melden; steht
-- dort «Stand 906», ist 910 nicht gespeichert (Probelauf statt Ausführen):
--
--   psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -v ON_ERROR_STOP=1 -f supabase/907_auth_eigen_verify.sql
--
-- Die Datei gibt keine Adressen aus, nur Zahlen. Idempotent: Ein zweiter Lauf
-- findet nichts mehr zu kappen. Kein Neustart von PostgREST nötig (gleiche
-- Signatur, keine neue Funktion, keine neue Tabelle).
-- ============================================================================

\set ON_ERROR_STOP on
\if :{?ausfuehren}
  \echo 'MODUS: AUSFUEHREN (Änderungen werden gespeichert)'
\else
  \echo 'MODUS: PROBELAUF (am Ende wird zurückgerollt)'
\endif

begin;

-- 0) Voraussetzungen
do $$
begin
  if to_regprocedure('public.auth_session_user(text)') is null
     or to_regprocedure('auth.session_ttl()') is null
     or to_regclass('auth.sessions') is null then
    raise exception '910: Die eigene Anmeldung fehlt. Zuerst 906_auth_eigen.sql.';
  end if;
end
$$;

-- 1) Dauer an einer Stelle: 14 Tage.
-- CREATE OR REPLACE behält Eigentümer und Rechte (906 hat sie entzogen).
create or replace function auth.session_ttl() returns interval language sql immutable as $$ select interval '14 days' $$;

-- 2) Nachschlagen ohne Verlängerung.
create or replace function public.auth_session_user(p_token_hmac text)
returns table (user_id uuid, email text, renewed boolean)
language plpgsql
security definer
set search_path = pg_catalog, auth
as $$
declare
  v_user uuid;
begin
  select s.user_id into v_user
    from auth.sessions s
   where s.token_hmac = p_token_hmac
     and s.expires_at > now()
     and s.created_at > now() - auth.session_ttl();

  if v_user is null then
    return;
  end if;

  return query select u.id, u.email, false from auth.users u where u.id = v_user;
end
$$;

-- 2b) Aufräumen nach derselben Regel wie das Nachschlagen: abgelaufene UND
-- über 14 Tage alte Sitzungen weg. Sonst wie in 906 (gleiche Signatur,
-- CREATE OR REPLACE behält die Rechte).
create or replace function public.auth_cleanup()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, auth
as $$
declare
  v_req integer;
  v_ses integer;
begin
  delete from auth.login_requests where created_at < now() - interval '24 hours';
  get diagnostics v_req = row_count;
  delete from auth.sessions
   where expires_at <= now()
      or created_at <= now() - auth.session_ttl();
  get diagnostics v_ses = row_count;
  return jsonb_build_object('anforderungen', v_req, 'sitzungen', v_ses);
end
$$;

comment on function public.auth_session_user(text) is
  'Eigene Anmeldung (906, 910): Person zur Sitzung. Gilt 14 Tage ab Anmeldung, '
  'keine Verlängerung; renewed ist immer false. Nur service_role.';

comment on table auth.sessions is
  'Sitzungen der eigenen Anmeldung (906). Im Browser liegt nur die zufällige '
  'Kennung (Cookie __Host-zeugnio_session), hier nur deren HMAC. Abmelden = '
  'Zeile löschen. Seit 910: 14 Tage ab Anmeldung, ohne Verlängerung.';

-- 3) Bestehende Sitzungen kappen. Nur Zahlen ausgeben.
select count(*)                                                        as sitzungen_gesamt,
       count(*) filter (where expires_at > now())                      as davon_gueltig_bisher,
       count(*) filter (where expires_at > created_at + auth.session_ttl())
                                                                       as zu_kappen,
       count(*) filter (where expires_at > now()
                          and created_at <= now() - auth.session_ttl()) as abgemeldet_ab_sofort
  from auth.sessions;

update auth.sessions
   set expires_at = created_at + auth.session_ttl()
 where expires_at > created_at + auth.session_ttl();

-- 4) Selbstprüfung: Rechte, Dauer, keine Zeile über der Grenze.
do $$
begin
  if auth.session_ttl() <> interval '14 days' then
    raise exception '910: auth.session_ttl() liefert nicht 14 Tage.';
  end if;
  if has_function_privilege('anon', 'public.auth_session_user(text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.auth_session_user(text)', 'EXECUTE') then
    raise exception '910: auth_session_user ist für Browser-Rollen ausführbar.';
  end if;
  if not has_function_privilege('service_role', 'public.auth_session_user(text)', 'EXECUTE') then
    raise exception '910: service_role darf auth_session_user nicht ausführen.';
  end if;
  if has_function_privilege('anon', 'auth.session_ttl()', 'EXECUTE')
     or has_function_privilege('authenticated', 'auth.session_ttl()', 'EXECUTE') then
    raise exception '910: auth.session_ttl() ist für Browser-Rollen ausführbar.';
  end if;
  if has_function_privilege('anon', 'public.auth_cleanup()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.auth_cleanup()', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.auth_cleanup()', 'EXECUTE') then
    raise exception '910: Rechte auf auth_cleanup stimmen nicht (nur service_role).';
  end if;
  if exists (select 1 from auth.sessions where expires_at > created_at + auth.session_ttl()) then
    raise exception '910: Es gibt Sitzungen über der Höchstdauer.';
  end if;
end
$$;

-- 5) Verhalten, mit einer Probe-Person in einem Sicherungspunkt. Alles hier
-- wird danach zurückgerollt, auch beim Ausführen.
savepoint probe_910;

do $$
declare
  r     record;
  n     integer;
  v_uid uuid;
  s1    text := repeat('9', 64);
begin
  -- Neue Sitzung über denselben Weg wie die Anmeldung: Ende = jetzt + 14 Tage.
  select * into r from auth.open_session('probe@probe-910.ch', s1, true);
  v_uid := r.user_id;
  if v_uid is null then
    raise exception '910: Probe-Sitzung liess sich nicht eröffnen.';
  end if;
  if (select abs(extract(epoch from (expires_at - (created_at + interval '14 days'))))
        from auth.sessions where token_hmac = s1) > 5 then
    raise exception '910: Neue Sitzung endet nicht 14 Tage nach der Anmeldung.';
  end if;

  -- Gilt und wird nicht verlängert, auch nach zwei Tagen Pause nicht.
  update auth.sessions set last_seen_at = now() - interval '2 days' where token_hmac = s1;
  select * into r from public.auth_session_user(s1);
  if r.user_id is distinct from v_uid then
    raise exception '910: Gültige Sitzung liefert nicht die Person.';
  end if;
  if r.renewed then
    raise exception '910: Sitzung wurde verlängert.';
  end if;
  if (select expires_at > created_at + interval '14 days' + interval '5 seconds'
        from auth.sessions where token_hmac = s1) then
    raise exception '910: expires_at liegt nach dem Nachschlagen hinter der Grenze.';
  end if;

  -- Älter als 14 Tage: gilt nicht, auch wenn expires_at noch in der Zukunft liegt.
  update auth.sessions
     set created_at = now() - interval '14 days' - interval '1 minute',
         expires_at = now() + interval '1 day'
   where token_hmac = s1;
  select count(*) into n from public.auth_session_user(s1);
  if n <> 0 then
    raise exception '910: Sitzung über der Höchstdauer gilt noch.';
  end if;

  -- Abgelaufen: gilt nicht.
  update auth.sessions
     set created_at = now() - interval '1 day',
         expires_at = now() - interval '1 second'
   where token_hmac = s1;
  select count(*) into n from public.auth_session_user(s1);
  if n <> 0 then
    raise exception '910: Abgelaufene Sitzung gilt noch.';
  end if;

  -- Aufräumen: über 14 Tage alt, expires_at aber noch in der Zukunft: weg.
  update auth.sessions
     set created_at = now() - interval '15 days',
         expires_at = now() + interval '1 day'
   where token_hmac = s1;
  perform public.auth_cleanup();
  if exists (select 1 from auth.sessions where token_hmac = s1) then
    raise exception '910: auth_cleanup lässt eine Sitzung über der Höchstdauer liegen.';
  end if;

  raise notice '910: Verhaltensprüfung bestanden.';
end
$$;

rollback to savepoint probe_910;

\if :{?ausfuehren}
  commit;
  \echo '910 AUSGEFUEHRT'
\else
  rollback;
  \echo '910 PROBELAUF OK (nichts gespeichert). Mit -v ausfuehren=1 erneut starten.'
\endif
