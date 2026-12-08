-- ============================================================================
-- 047_funktionsrechte.sql
-- Folge zum Datenbank-Check vom 07.12.2026 (nur Repo, Plan
-- «Sicherheitscheck DB + Kennzahlen-Zugang»). Drei kleine Befunde zu den
-- Ausführungsrechten auf Funktionen.
-- (045 Hash-Gruppe weiterhin reserviert.)
-- ============================================================================
--
-- HINTERGRUND
--
-- PostgreSQL gibt jede neu angelegte Funktion zuerst PUBLIC zum Ausführen frei,
-- also jeder Rolle, auch anon. Die Migrationen holen das bisher pro Funktion
-- mit einem eigenen REVOKE nach. Wo das fehlt, kann jede Rolle die Funktion
-- über die Daten-API als /rpc/<name> aufrufen.
--
-- 1) zeugnio_user_in_company_org (035) ist SECURITY DEFINER, nimmt eine
--    beliebige Benutzer-ID und beantwortet, ob diese Person zur Organisation
--    einer Firma gehört. Sie war für PUBLIC ausführbar, also auch für anon,
--    und antwortete jeder angemeldeten Person für JEDE Organisation.
--    Gebraucht wird sie weiter: die Regel «Team managers insert company
--    access» auf company_members (035) ruft sie auf; 044 hat diese Regel nicht
--    ersetzt (lokal am 07.12.2026 nachgeprüft). Darum:
--      - anon und PUBLIC verlieren EXECUTE (anon darf in company_members
--        nichts einfügen, die Regel wird für anon nie ausgewertet);
--      - die Funktion antwortet angemeldeten Personen nur noch für
--        Organisationen, in denen sie selbst aktiv sind, wie die Varianten aus
--        044. Wer die Regel erfüllt (zeugnio_can_manage_team), ist das immer.
--        Der Server (service_role, auth.uid() ist null) bekommt immer Antwort.
--
-- 2) debug_whoami (900) ist für anon freigegeben und verrät session_user und
--    search_path. Gebraucht wird sie nur von deploy/nine/postgrest-probe.mjs,
--    und zwar als authenticated und als service_role. anon verliert das Recht.
--    Die Funktion gibt es nur auf advisori01, darum der Umweg über DO.
--
-- 3) Vorgaberecht: Neue Funktionen der Schreibrolle sind ab jetzt NICHT mehr
--    für PUBLIC ausführbar, nur noch für service_role. Wer eine Funktion für
--    authenticated oder anon braucht, gibt sie ausdrücklich frei.
--
--    ACHTUNG für künftige Migrationen: Ruft eine Zeilenregel OHNE «to …» eine
--    neue Hilfsfunktion auf, braucht auch anon EXECUTE. Sonst bricht jede
--    anon-Abfrage auf dieser Tabelle mit «permission denied for function» ab,
--    statt leer zu bleiben. Die Hilfsfunktionen aus 033/035 betrifft das nicht,
--    sie bestehen schon und behalten ihre Rechte.
--
--    Das Vorgaberecht steht ohne «in schema»: PostgreSQL kann pro Schema nur
--    Rechte DAZUgeben, das PUBLIC-Recht lässt sich nur global entziehen. Es gilt
--    für Funktionen, die die ausführende Rolle (die Schreibrolle) in DIESER
--    Datenbank anlegt.
--
-- BEWUSST NICHT GEÄNDERT
--
--   - zeugnio_certificate_company und die übrigen Helfer aus 033: Die
--     Zeilenregeln auf manager_invitations, evaluations u. a. haben kein
--     «to …» und rufen sie darum auch für anon auf. Ohne EXECUTE brächen diese
--     Abfragen ab. Für anon liefern die Helfer nur false bzw. eine Firmen-ID zu
--     einer Zeugnis-ID, die man schon kennen muss.
--   - ensure_auth_user (902): seit B2 ungenutzt, aber schon nur für
--     service_role frei; 903 prüft das. Aufräumen gehört in einen eigenen
--     Schritt mit 903 und 908.
--
-- Idempotent.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) zeugnio_user_in_company_org: nicht für anon, nur über eigene Organisationen
-- ----------------------------------------------------------------------------
-- «create or replace» behält die Rechte der Funktion; die Zeilen danach setzen
-- sie trotzdem ausdrücklich.
create or replace function public.zeugnio_user_in_company_org(p_company_id uuid, p_user_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.companies c
    join public.organization_members om on om.organization_id = c.organization_id
    where c.id = p_company_id
      and om.user_id = p_user_id
      and om.deactivated_at is null
      and (auth.uid() is null or public.zeugnio_is_org_member(c.organization_id))
  );
$$;

revoke execute on function public.zeugnio_user_in_company_org(uuid, uuid) from public, anon;
grant  execute on function public.zeugnio_user_in_company_org(uuid, uuid) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2) debug_whoami nicht mehr für anon
-- ----------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.debug_whoami()') is not null then
    revoke execute on function public.debug_whoami() from public, anon;
    grant  execute on function public.debug_whoami() to authenticated, service_role;
  end if;
end
$$;

-- ----------------------------------------------------------------------------
-- 3) Neue Funktionen: nicht mehr für PUBLIC, nur für service_role
-- ----------------------------------------------------------------------------
alter default privileges revoke execute on functions from public;
alter default privileges in schema public grant execute on functions to service_role;
