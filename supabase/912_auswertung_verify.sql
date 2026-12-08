-- ============================================================================
-- zeugnio.ch – Gegenprobe für die Kennzahlen-Rolle (911_0 und 911)
-- ----------------------------------------------------------------------------
-- Ändert nichts. Alles läuft in einer Transaktion, die mit ROLLBACK endet.
-- Jede Prüfung meldet «ok» oder bricht mit einer Fehlermeldung ab, die sagt,
-- was nicht stimmt. Am Ende steht «912: alles ok».
--
-- Ausführung als nmd_zeugnio (die Schreibrolle darf seit 911_0 in die Rolle
-- wechseln, ohne ihr Passwort):
--   psql -w -h 127.0.0.1 -U nmd_zeugnio -d nmd_zeugnio -X -v ON_ERROR_STOP=1 \
--        -f supabase/912_auswertung_verify.sql
-- ============================================================================
\set ON_ERROR_STOP on
\pset pager off

begin;

-- ----------------------------------------------------------------------------
-- 1) Rolle: anmelden ja, Sonderrechte nein, keine gefährliche Mitgliedschaft
-- ----------------------------------------------------------------------------
do $$
declare
  r pg_roles%rowtype;
  n int;
begin
  select * into r from pg_roles where rolname = 'zeugnio_auswertung';
  if not found then raise exception '912/1: Rolle zeugnio_auswertung fehlt (911_0).'; end if;
  if not r.rolcanlogin then raise exception '912/1: Rolle darf sich nicht anmelden.'; end if;
  if r.rolsuper or r.rolbypassrls or r.rolcreaterole or r.rolcreatedb or r.rolreplication then
    raise exception '912/1: Rolle hat ein Sonderrecht (super/bypassrls/createrole/createdb/replication).';
  end if;
  if r.rolconnlimit not between 1 and 5 then
    raise exception '912/1: CONNECTION LIMIT ist %, erwartet 1 bis 5.', r.rolconnlimit;
  end if;
  if r.rolvaliduntil is null then
    raise exception '912/1: Passwort ohne Ablauf (VALID UNTIL fehlt).';
  end if;

  -- Mitglied in einer Rolle, die schreibt oder RLS-Regeln hat? Darf nicht sein.
  select count(*) into n
    from pg_auth_members m
    join pg_roles g on g.oid = m.roleid
    join pg_roles u on u.oid = m.member
   where u.rolname = 'zeugnio_auswertung'
     and g.rolname not like '%\_ro' escape '\';
  if n > 0 then
    raise exception '912/1: zeugnio_auswertung ist Mitglied einer anderen Rolle als der _ro-Rolle.';
  end if;

  -- Darf authenticator (PostgREST) in sie wechseln oder sie erben? Darf nicht sein.
  if to_regrole('authenticator') is not null
     and pg_has_role('authenticator', 'zeugnio_auswertung', 'MEMBER') then
    raise exception '912/1: authenticator ist Mitglied von zeugnio_auswertung.';
  end if;

  if not has_database_privilege('zeugnio_auswertung', current_database(), 'CONNECT') then
    raise exception '912/1: zeugnio_auswertung hat kein CONNECT.';
  end if;
  raise notice '912/1 ok: Rolle, Sonderrechte, Mitgliedschaften, CONNECT';
end
$$;

-- ----------------------------------------------------------------------------
-- 2) Schema auswertung: wer kommt heran
-- ----------------------------------------------------------------------------
do $$
declare
  rolle text;
begin
  if to_regnamespace('auswertung') is null then
    raise exception '912/2: Schema auswertung fehlt (911).';
  end if;
  if not has_schema_privilege('zeugnio_auswertung', 'auswertung', 'USAGE') then
    raise exception '912/2: zeugnio_auswertung hat kein USAGE auf auswertung.';
  end if;
  foreach rolle in array array['anon', 'authenticated', 'service_role', 'authenticator', 'nmd_zeugnio_ro']
  loop
    if to_regrole(rolle) is not null and has_schema_privilege(rolle, 'auswertung', 'USAGE') then
      raise exception '912/2: % hat USAGE auf auswertung. Das Schema wäre über diese Rolle lesbar.', rolle;
    end if;
  end loop;
  if has_schema_privilege('zeugnio_auswertung', 'auswertung', 'CREATE') then
    raise exception '912/2: zeugnio_auswertung darf in auswertung Objekte anlegen.';
  end if;
  raise notice '912/2 ok: nur zeugnio_auswertung (und die Eigentümerin) kommt an auswertung';
end
$$;

-- ----------------------------------------------------------------------------
-- 3) Sichten: keine Spalte, deren Name nach Personendaten aussieht
-- ----------------------------------------------------------------------------
-- Grobe Sperrliste. Sie ersetzt nicht den Blick auf jede neue Sicht (Regeln im
-- Kopf von 911), fängt aber das Offensichtliche.
do $$
declare
  treffer text;
begin
  select string_agg(table_name || '.' || column_name, ', ') into treffer
    from information_schema.columns
   where table_schema = 'auswertung'
     and column_name ~* '(e?mail|name|phone|telefon|adress|address|birth|geburt|text|token|hash|hmac|ip$|_ip|key|path|pfad|_id$|^id$|user|ort$|city|signature)';
  if treffer is not null then
    raise exception '912/3: verdächtige Spalten in auswertung: %', treffer;
  end if;
  raise notice '912/3 ok: keine Spalte mit verdächtigem Namen';
end
$$;

-- ----------------------------------------------------------------------------
-- 4) Als zeugnio_auswertung: was sieht die Rolle wirklich
-- ----------------------------------------------------------------------------
set local role zeugnio_auswertung;
-- Bewusst OHNE transaction_read_only: Die Rolle kann diese Einstellung in ihrer
-- Sitzung selbst ausschalten. 4c prüft darum, dass Schreiben schon an den
-- fehlenden RECHTEN scheitert, nicht erst an der Einstellung.

do $$
declare
  r record;
  n bigint;
  gesperrt int := 0;
  leer int := 0;
begin
  -- 4a: jede Tabelle in public muss 0 Zeilen liefern ODER ganz gesperrt sein.
  for r in select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
            where ns.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
            order by 1
  loop
    begin
      execute format('select count(*) from public.%I', r.relname) into n;
      if n > 0 then
        raise exception '912/4a: zeugnio_auswertung sieht % Zeilen in public.%. Erwartet 0.', n, r.relname;
      end if;
      leer := leer + 1;
    exception when insufficient_privilege then
      gesperrt := gesperrt + 1;
    end;
  end loop;
  raise notice '912/4a ok: public – % Tabellen leer, % gesperrt, keine mit Zeilen', leer, gesperrt;

  -- 4b: auth.* muss gesperrt sein.
  for r in select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
            where ns.nspname = 'auth' and c.relkind in ('r', 'p', 'v', 'm')
  loop
    begin
      execute format('select count(*) from auth.%I', r.relname) into n;
      raise exception '912/4b: zeugnio_auswertung kann auth.% lesen.', r.relname;
    exception when insufficient_privilege then
      null;
    end;
  end loop;
  raise notice '912/4b ok: auth.* gesperrt';

  -- 4c: Schreiben muss an fehlenden Rechten scheitern (nicht am Lesemodus).
  declare
    probe text;
  begin
    foreach probe in array array[
      'create temp table _probe (x int)',
      'create table public._probe (x int)',
      'create table auswertung._probe (x int)',
      'create view auswertung._probe as select 1 as x',
      'insert into public.rate_limit_counters (key, window_start) values (''_probe'', now())',
      'update public.employees set first_name = first_name',
      'delete from public.phrase_blocks',
      'select public.check_rate_limit(''_probe'', 1, 1000)'
    ]
    loop
      begin
        execute probe;
        raise exception '912/4c: zeugnio_auswertung konnte ausführen: %', probe;
      exception when insufficient_privilege then
        null;
      end;
    end loop;
  end;
  raise notice '912/4c ok: Schreiben scheitert an fehlenden Rechten (8 Proben)';

  -- 4d: jede Sicht in auswertung ist lesbar.
  for r in select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
            where ns.nspname = 'auswertung' and c.relkind = 'v' order by 1
  loop
    execute format('select count(*) from auswertung.%I', r.relname) into n;
  end loop;
  raise notice '912/4d ok: alle Sichten in auswertung lesbar';
end
$$;

reset role;

\echo
\echo '== Beispiel: auswertung.ueberblick'
select * from auswertung.ueberblick;

rollback;

\echo
\echo '912: alles ok, wenn oben sieben Zeilen «912/… ok» stehen und kein Fehler.'
