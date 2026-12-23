-- ============================================================================
-- Test für die Kennzahlen des Produkt-Cockpits (913_cockpit_kennzahlen.sql)
-- ============================================================================
-- Läuft gegen eine WEGWERF-Datenbank mit allen Migrationen und 913, nie gegen
-- die Produktion. Alles steckt in einer Transaktion, die am Ende zurückgerollt
-- wird.
--
--   psql -X -v ON_ERROR_STOP=1 -d <testdb> -f scripts/test-cockpit-kennzahlen.sql
--
-- Am Ende steht «ALLE COCKPIT-TESTS BESTANDEN».
-- Jede Prüfung liest vorher den Stand aus public.cockpit_kennzahlen() und
-- erwartet eine Differenz. So läuft der Test auch auf einer Datenbank, in der
-- schon Zeugnisse, Konten und Anmeldungen liegen. «Heute» ist der Kalendertag
-- in Europe/Zurich. Ohne temporäre Tabellen (auf nine hat PUBLIC kein
-- TEMPORARY); Zwischenwerte liegen bei Bedarf in set_config.
-- ============================================================================

\set ON_ERROR_STOP on
begin;

-- ---------------------------------------------------------------------------
-- T1. Rechte: nur service_role führt die Funktion aus, an Tagestabelle und
--     Trigger-Funktion kommt keine Rolle der Anwendung heran.
-- ---------------------------------------------------------------------------
do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, 'public.cockpit_kennzahlen()', 'EXECUTE') then
      raise exception 'FEHLER T1: % darf public.cockpit_kennzahlen() ausführen', r;
    end if;
  end loop;
  if not has_function_privilege('service_role', 'public.cockpit_kennzahlen()', 'EXECUTE') then
    raise exception 'FEHLER T1: service_role darf public.cockpit_kennzahlen() nicht ausführen';
  end if;
  foreach r in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(r, 'auth.anmeldungen_pro_tag', 'SELECT')
       or has_table_privilege(r, 'auth.anmeldungen_pro_tag', 'INSERT') then
      raise exception 'FEHLER T1: % kommt an auth.anmeldungen_pro_tag heran', r;
    end if;
    if has_function_privilege(r, 'auth.zaehle_anmeldung()', 'EXECUTE') then
      raise exception 'FEHLER T1: % darf auth.zaehle_anmeldung() ausführen', r;
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- T2a. Form auf dem Ausgangsstand, aufgerufen als service_role wie über
--      PostgREST: genau die vereinbarten Schlüssel, nur Zahlen, jede
--      Tagesreihe ein Array (in einer frischen Datenbank leer, also []).
--      Die Einträge der Tagesreihen prüft T2b am Schluss.
-- ---------------------------------------------------------------------------
set local role service_role;
do $$
declare
  k jsonb := public.cockpit_kennzahlen();
  reihe text;
begin
  if array(select x from jsonb_object_keys(k) x order by x)
     <> array(select y from unnest(array['counters', 'daily', 'extras']) y order by y) then
    raise exception 'FEHLER T2: Schlüssel oben sind %', array(select jsonb_object_keys(k));
  end if;
  if array(select x from jsonb_object_keys(k -> 'counters') x order by x)
     <> array(select y from unnest(array['items', 'accounts', 'logins']) y order by y) then
    raise exception 'FEHLER T2: Schlüssel in counters sind %', array(select jsonb_object_keys(k -> 'counters'));
  end if;
  if array(select x from jsonb_object_keys(k -> 'daily') x order by x)
     <> array(select y from unnest(array['items', 'accounts', 'logins']) y order by y) then
    raise exception 'FEHLER T2: Schlüssel in daily sind %', array(select jsonb_object_keys(k -> 'daily'));
  end if;
  if array(select x from jsonb_object_keys(k -> 'extras') x order by x)
     <> array(select y from unnest(array[
          'organisationen', 'firmen', 'entwurf', 'bei_vorgesetzten',
          'bewertung_eingegangen', 'widerrufen', 'einladungen',
          'einladungen_abgegeben', 'echtheitspruefungen', 'aktive_konten_7_tage']) y order by y) then
    raise exception 'FEHLER T2: Schlüssel in extras sind %', array(select jsonb_object_keys(k -> 'extras'));
  end if;
  if exists (select 1 from jsonb_each(k -> 'counters') where jsonb_typeof(value) <> 'number')
     or exists (select 1 from jsonb_each(k -> 'extras') where jsonb_typeof(value) <> 'number') then
    raise exception 'FEHLER T2: Ein Zähler oder eine Zusatzzahl ist keine Zahl: %', k;
  end if;
  for reihe in select jsonb_object_keys(k -> 'daily') loop
    if jsonb_typeof(k -> 'daily' -> reihe) <> 'array' then
      raise exception 'FEHLER T2: daily.% ist kein Array, sondern %', reihe, jsonb_typeof(k -> 'daily' -> reihe);
    end if;
  end loop;
end $$;
reset role;

-- ---------------------------------------------------------------------------
-- T3. Neues Konto: accounts +1, Tageswert von heute +1.
-- ---------------------------------------------------------------------------
do $$
declare
  heute   text := to_char((now() at time zone 'Europe/Zurich')::date, 'YYYY-MM-DD');
  vorher  jsonb := public.cockpit_kennzahlen();
  nachher jsonb;
  tag_vorher  bigint;
  tag_nachher bigint;
begin
  insert into auth.users (id, email) values
    ('00000000-0000-0000-0000-00000000cc01', 'konto@test-cockpit.zeugnio.ch');
  insert into public.profiles (id, email)
  values ('00000000-0000-0000-0000-00000000cc01', 'konto@test-cockpit.zeugnio.ch')
  on conflict (id) do nothing;

  nachher := public.cockpit_kennzahlen();
  if (nachher #>> '{counters,accounts}')::bigint <> (vorher #>> '{counters,accounts}')::bigint + 1 then
    raise exception 'FEHLER T3: accounts % -> %, erwartet +1',
      vorher #>> '{counters,accounts}', nachher #>> '{counters,accounts}';
  end if;
  select coalesce(sum((e ->> 1)::bigint), 0) into tag_vorher
    from jsonb_array_elements(vorher #> '{daily,accounts}') e where e ->> 0 = heute;
  select coalesce(sum((e ->> 1)::bigint), 0) into tag_nachher
    from jsonb_array_elements(nachher #> '{daily,accounts}') e where e ->> 0 = heute;
  if tag_nachher <> tag_vorher + 1 then
    raise exception 'FEHLER T3: Tageswert accounts für % ist % -> %, erwartet +1', heute, tag_vorher, tag_nachher;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- T4. Neue Sitzung (Anmeldung): logins +1, Tageswert von heute +1. Gezählt
--     wird der Zürcher Tag: 31.12. 23:30 UTC ist in Zürich schon der 1.1.
-- ---------------------------------------------------------------------------
do $$
declare
  heute   text := to_char((now() at time zone 'Europe/Zurich')::date, 'YYYY-MM-DD');
  vorher  jsonb := public.cockpit_kennzahlen();
  nachher jsonb;
  tag_vorher  bigint;
  tag_nachher bigint;
  neujahr_vorher  bigint;
  silvester_vorher bigint;
begin
  insert into auth.sessions (token_hmac, user_id, expires_at)
  values (repeat('a', 64), '00000000-0000-0000-0000-00000000cc01', now() + interval '14 days');

  nachher := public.cockpit_kennzahlen();
  if (nachher #>> '{counters,logins}')::bigint <> (vorher #>> '{counters,logins}')::bigint + 1 then
    raise exception 'FEHLER T4: logins % -> %, erwartet +1',
      vorher #>> '{counters,logins}', nachher #>> '{counters,logins}';
  end if;
  select coalesce(sum((e ->> 1)::bigint), 0) into tag_vorher
    from jsonb_array_elements(vorher #> '{daily,logins}') e where e ->> 0 = heute;
  select coalesce(sum((e ->> 1)::bigint), 0) into tag_nachher
    from jsonb_array_elements(nachher #> '{daily,logins}') e where e ->> 0 = heute;
  if tag_nachher <> tag_vorher + 1 then
    raise exception 'FEHLER T4: Tageswert logins für % ist % -> %, erwartet +1', heute, tag_vorher, tag_nachher;
  end if;

  select coalesce(sum(anzahl), 0) into neujahr_vorher   from auth.anmeldungen_pro_tag where tag = '2027-01-01';
  select coalesce(sum(anzahl), 0) into silvester_vorher from auth.anmeldungen_pro_tag where tag = '2026-12-31';
  insert into auth.sessions (token_hmac, user_id, created_at, expires_at)
  values (repeat('b', 64), '00000000-0000-0000-0000-00000000cc01',
          '2026-12-31 23:30:00+00', '2027-01-14 23:30:00+00');
  if (select coalesce(sum(anzahl), 0) from auth.anmeldungen_pro_tag where tag = '2027-01-01') <> neujahr_vorher + 1 then
    raise exception 'FEHLER T4: Sitzung vom 31.12. 23:30 UTC zählt nicht auf den 1.1. (Zürich)';
  end if;
  if (select coalesce(sum(anzahl), 0) from auth.anmeldungen_pro_tag where tag = '2026-12-31') <> silvester_vorher then
    raise exception 'FEHLER T4: Sitzung vom 31.12. 23:30 UTC zählt auf den 31.12. (UTC statt Zürich)';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- T5. Kaputte Zählung: Die Anmeldung gelingt trotzdem, gezählt wird nichts
--     (der Trigger fängt den Fehler ab und schreibt nur eine Warnung ins Log).
-- ---------------------------------------------------------------------------
select set_config('cockpit_test.logins_vorher',
                  (select coalesce(sum(anzahl), 0)::text from auth.anmeldungen_pro_tag), true);
alter table auth.anmeldungen_pro_tag rename to anmeldungen_pro_tag_weg;
do $$
begin
  begin
    insert into auth.sessions (token_hmac, user_id, expires_at)
    values (repeat('c', 64), '00000000-0000-0000-0000-00000000cc01', now() + interval '14 days');
  exception when others then
    raise exception 'FEHLER T5: Anmeldung scheitert an der kaputten Zählung (SQLSTATE %): %', sqlstate, sqlerrm;
  end;
  if not exists (select 1 from auth.sessions where token_hmac = repeat('c', 64)) then
    raise exception 'FEHLER T5: Sitzung fehlt nach dem Einfügen';
  end if;
end $$;
alter table auth.anmeldungen_pro_tag_weg rename to anmeldungen_pro_tag;
do $$
begin
  -- Gleich viele wie vorher: Der Fehlerweg im Trigger lief wirklich (und die
  -- Zahl landete nicht über einen alten Plan doch in der umbenannten Tabelle).
  if (select coalesce(sum(anzahl), 0) from auth.anmeldungen_pro_tag)
     <> current_setting('cockpit_test.logins_vorher')::numeric then
    raise exception 'FEHLER T5: Bei umbenannter Tabelle wurde trotzdem gezählt';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- T6. Zeugnisse: Ausstellen zählt (items +1, Tageswert +1). Löschen lässt
--     items gleich, weil der Eintrag im Prüfregister mitzählt. Ein Entwurf
--     zählt bei entwurf, nicht bei items.
-- ---------------------------------------------------------------------------
insert into public.companies (id, name, created_by_user_id) values
  ('00000000-0000-0000-0000-00000000cc11', 'Cockpittest AG', '00000000-0000-0000-0000-00000000cc01');
insert into public.employees (id, company_id, first_name, last_name, function_title, entry_date) values
  ('00000000-0000-0000-0000-00000000cc21', '00000000-0000-0000-0000-00000000cc11',
   'Erika', 'Muster', 'Sachbearbeiterin', '2020-01-01');

do $$
declare
  heute   text := to_char((now() at time zone 'Europe/Zurich')::date, 'YYYY-MM-DD');
  vorher  jsonb := public.cockpit_kennzahlen();
  nachher jsonb;
  danach  jsonb;
  tag_vorher  bigint;
  tag_nachher bigint;
  tag_danach  bigint;
begin
  -- Ausgestellt (wie test-loeschen.sql, ohne Sitzung greift der Siegel-Wächter nicht)
  insert into public.certificates
    (id, company_id, employee_id, type, status, hash, hash_version, canonical_content, meta_snapshot,
     signature, signing_key_id, finalized_at, created_by_user_id)
  values
    ('00000000-0000-0000-0000-00000000cc31', '00000000-0000-0000-0000-00000000cc11',
     '00000000-0000-0000-0000-00000000cc21', 'schluss', 'final', repeat('7', 64), 2,
     'Erika Muster war bei uns als Sachbearbeiterin tätig.',
     '{"employer":"Cockpittest AG","documentTitle":"Arbeitszeugnis"}'::jsonb,
     'c2lnbmF0dXI=', 'zeugnio-test', now(), '00000000-0000-0000-0000-00000000cc01');

  nachher := public.cockpit_kennzahlen();
  if (nachher #>> '{counters,items}')::bigint <> (vorher #>> '{counters,items}')::bigint + 1 then
    raise exception 'FEHLER T6: items % -> %, erwartet +1',
      vorher #>> '{counters,items}', nachher #>> '{counters,items}';
  end if;
  select coalesce(sum((e ->> 1)::bigint), 0) into tag_vorher
    from jsonb_array_elements(vorher #> '{daily,items}') e where e ->> 0 = heute;
  select coalesce(sum((e ->> 1)::bigint), 0) into tag_nachher
    from jsonb_array_elements(nachher #> '{daily,items}') e where e ->> 0 = heute;
  if tag_nachher <> tag_vorher + 1 then
    raise exception 'FEHLER T6: Tageswert items für % ist % -> %, erwartet +1', heute, tag_vorher, tag_nachher;
  end if;

  -- Löschen wie die Löschfunktionen (036): Eintrag im Prüfregister.
  perform set_config('zeugnio.loeschen', 'on', true);
  delete from public.certificates where id = '00000000-0000-0000-0000-00000000cc31';
  perform set_config('zeugnio.loeschen', '', true);
  if not exists (select 1 from public.certificate_register
                  where certificate_id = '00000000-0000-0000-0000-00000000cc31') then
    raise exception 'FEHLER T6: Gelöschtes Zeugnis fehlt im Prüfregister';
  end if;

  danach := public.cockpit_kennzahlen();
  if (danach #>> '{counters,items}')::bigint <> (nachher #>> '{counters,items}')::bigint then
    raise exception 'FEHLER T6: items sinkt beim Löschen: % -> %',
      nachher #>> '{counters,items}', danach #>> '{counters,items}';
  end if;
  select coalesce(sum((e ->> 1)::bigint), 0) into tag_danach
    from jsonb_array_elements(danach #> '{daily,items}') e where e ->> 0 = heute;
  if tag_danach <> tag_nachher then
    raise exception 'FEHLER T6: Tageswert items sinkt beim Löschen: % -> %', tag_nachher, tag_danach;
  end if;

  -- Entwurf
  insert into public.certificates (id, company_id, employee_id, type, created_by_user_id) values
    ('00000000-0000-0000-0000-00000000cc32', '00000000-0000-0000-0000-00000000cc11',
     '00000000-0000-0000-0000-00000000cc21', 'schluss', '00000000-0000-0000-0000-00000000cc01');
  nachher := public.cockpit_kennzahlen();
  if (nachher #>> '{extras,entwurf}')::bigint <> (danach #>> '{extras,entwurf}')::bigint + 1 then
    raise exception 'FEHLER T6: entwurf % -> %, erwartet +1',
      danach #>> '{extras,entwurf}', nachher #>> '{extras,entwurf}';
  end if;
  if (nachher #>> '{counters,items}')::bigint <> (danach #>> '{counters,items}')::bigint then
    raise exception 'FEHLER T6: Ein Entwurf zählt bei items mit';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- T7. Kontolöschung über zeugnio_delete_account (036, als service_role wie die
--     Route): Protokollzeile, Profil und auth.users weg, accounts bleibt gleich.
-- ---------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000cc07', 'weg@test-cockpit.zeugnio.ch');
insert into public.profiles (id, email)
values ('00000000-0000-0000-0000-00000000cc07', 'weg@test-cockpit.zeugnio.ch')
on conflict (id) do nothing;
select set_config('cockpit_test.konten_vorher',
                  public.cockpit_kennzahlen() #>> '{counters,accounts}', true);

select set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select public.zeugnio_delete_account('00000000-0000-0000-0000-00000000cc07');
reset role;

do $$
begin
  if exists (select 1 from public.profiles where id = '00000000-0000-0000-0000-00000000cc07')
     or exists (select 1 from auth.users where id = '00000000-0000-0000-0000-00000000cc07') then
    raise exception 'FEHLER T7: Konto nicht gelöscht (Profil oder auth.users)';
  end if;
  if not exists (select 1 from public.deletion_log
                  where scope = 'account' and actor_user_id = '00000000-0000-0000-0000-00000000cc07') then
    raise exception 'FEHLER T7: Protokollzeile scope = account fehlt';
  end if;
  if (public.cockpit_kennzahlen() #>> '{counters,accounts}')::bigint
     <> current_setting('cockpit_test.konten_vorher')::bigint then
    raise exception 'FEHLER T7: accounts % -> %, erwartet unverändert',
      current_setting('cockpit_test.konten_vorher'), public.cockpit_kennzahlen() #>> '{counters,accounts}';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- T2b. Form der Tagesreihen, jetzt mit Einträgen aus T3, T4 und T6: jede
--      Reihe hat Einträge, jeder ist [Tag als Text, Zahl > 0], aufsteigend,
--      nur heute und die 29 Tage davor (der 1.1.2027 aus T4 liegt in der
--      Zukunft und fehlt, solange heute davor liegt).
-- ---------------------------------------------------------------------------
set local role service_role;
do $$
declare
  k     jsonb := public.cockpit_kennzahlen();
  heute date  := (now() at time zone 'Europe/Zurich')::date;
  reihe text;
  e     jsonb;
  davor date;
begin
  for reihe in select jsonb_object_keys(k -> 'daily') loop
    if jsonb_array_length(k -> 'daily' -> reihe) = 0 then
      raise exception 'FEHLER T2: daily.% ist leer, erwartet Einträge aus T3 bis T6', reihe;
    end if;
    davor := null;
    for e in select jsonb_array_elements(k -> 'daily' -> reihe) loop
      if jsonb_typeof(e) <> 'array' then
        raise exception 'FEHLER T2: Eintrag % in daily.% ist kein Array', e, reihe;
      end if;
      if jsonb_array_length(e) <> 2
         or jsonb_typeof(e -> 0) <> 'string'
         or jsonb_typeof(e -> 1) <> 'number' then
        raise exception 'FEHLER T2: Eintrag % in daily.% ist nicht [Tag, Zahl]', e, reihe;
      end if;
      if (e ->> 0) !~ '^\d{4}-\d{2}-\d{2}$' or (e ->> 1)::numeric <= 0 then
        raise exception 'FEHLER T2: Eintrag % in daily.% hat kein Datum JJJJ-MM-TT oder keine Zahl > 0', e, reihe;
      end if;
      if (e ->> 0)::date not between heute - 29 and heute then
        raise exception 'FEHLER T2: Tag % in daily.% liegt nicht in den letzten 30 Tagen', e ->> 0, reihe;
      end if;
      if davor is not null and (e ->> 0)::date <= davor then
        raise exception 'FEHLER T2: daily.% ist nicht aufsteigend (% nach %)', reihe, e ->> 0, davor;
      end if;
      davor := (e ->> 0)::date;
    end loop;
  end loop;
end $$;
reset role;

rollback;
\echo 'ALLE COCKPIT-TESTS BESTANDEN'
