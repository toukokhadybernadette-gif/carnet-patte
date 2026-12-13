-- Carnet Patte, étape 5 des comptes : notifications de rappels (Web Push), pour les comptes gratuits ET Premium.
-- À coller TEL QUEL dans Supabase → SQL Editor → New query → Run, APRÈS etape2.sql. On peut le relancer sans risque (rien n'est perdu).
--
-- Principes :
--  * STRICT MINIMUM stocké : la date du rappel, son titre, le nom de l'animal (+ la règle d'envoi : activé, heure, fuseau) et, par appareil, l'adresse
--    d'envoi du navigateur (endpoint, p256dh, auth : indispensables au Web Push). Rien d'autre : ni notes, ni photos, ni dates de naissance.
--  * RLS activée sur les trois tables : chacun ne VOIT que ses propres lignes. Rien pour « anon » (visiteur non connecté).
--  * Aucune écriture directe : l'appli passe par des fonctions (security definer) qui vérifient tout (heure 0-23, fuseau réel, tailles, plafonds).
--  * Désactiver les notifications (ou supprimer le compte : on delete cascade) EFFACE tout, sans stèle ni copie.
--  * L'envoi est fait par l'Edge Function « rappels-push » (clé de service, qui contourne la RLS côté serveur seulement), appelée chaque heure par pg_cron.
--    Les clés VAPID et le secret de l'appel sont dans les secrets Supabase, JAMAIS dans ce fichier ni dans le dépôt (voir NOTIFICATIONS.md).
--  * Reste dans l'offre gratuite : 24 appels par jour, lignes minuscules, rappels passés purgés chaque nuit.

-- ===== 1. Tables =====
create table if not exists public.notif_reglages (
  user_id uuid        primary key references auth.users (id) on delete cascade,
  actif   boolean     not null default true,
  heure   smallint    not null default 9 check (heure between 0 and 23),          -- heure LOCALE d'envoi (9 h par défaut)
  fuseau  text        not null default 'Europe/Paris' check (char_length(fuseau) between 1 and 64),
  maj_le  timestamptz not null default now()
);

-- Limite des notifications de test : les heures des derniers envois (voir reserver_test_notif, section 3f)
alter table public.notif_reglages add column if not exists tests_le timestamptz[] not null default '{}';

create table if not exists public.notif_appareils (
  id       uuid        primary key default gen_random_uuid(),
  user_id  uuid        not null references auth.users (id) on delete cascade,
  -- Seulement les VRAIS services Web Push (Apple, Google, Mozilla, Microsoft) : jamais une adresse quelconque que le serveur irait appeler (SSRF)
  endpoint text        not null unique check (char_length(endpoint) <= 1000 and endpoint ~* '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com)(:443)?/'),
  p256dh   text        not null check (char_length(p256dh) between 1 and 200),
  auth     text        not null check (char_length(auth) between 1 and 100),
  cree_le  timestamptz not null default now()
);
create index if not exists notif_appareils_user on public.notif_appareils (user_id);

create table if not exists public.notif_rappels (
  user_id   uuid        not null references auth.users (id) on delete cascade,
  soin_id   text        not null check (char_length(soin_id) between 1 and 80),
  date      date        not null,                                                 -- le jour du rappel
  titre     text        not null check (char_length(titre) between 1 and 120),    -- ex. « Vaccin — CHPPiL + rage »
  animal    text        not null check (char_length(animal) between 1 and 80),   -- le nom de l'animal
  envoye_le timestamptz,                                                          -- posé par le serveur après l'envoi : pas de doublon
  primary key (user_id, soin_id)
);
create index if not exists notif_rappels_a_envoyer on public.notif_rappels (date) where envoye_le is null;

-- ===== 2. RLS : lecture de SES lignes seulement, aucune écriture directe =====
alter table public.notif_reglages enable row level security;
alter table public.notif_appareils enable row level security;
alter table public.notif_rappels  enable row level security;

drop policy if exists "notif_reglages : lire les siens" on public.notif_reglages;
create policy "notif_reglages : lire les siens" on public.notif_reglages for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "notif_appareils : lire les siens" on public.notif_appareils;
create policy "notif_appareils : lire les siens" on public.notif_appareils for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "notif_rappels : lire les siens" on public.notif_rappels;
create policy "notif_rappels : lire les siens" on public.notif_rappels for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.notif_reglages, public.notif_appareils, public.notif_rappels from public, anon, authenticated;
grant select on public.notif_reglages, public.notif_appareils, public.notif_rappels to authenticated;
-- L'Edge Function « rappels-push » (clé de service) lit les rappels et les réglages, marque les rappels envoyés et oublie les appareils disparus :
-- sans ces droits explicites elle ne voit aucune ligne (réponse {"comptes":0,"envoyes":0}). anon et authenticated n'ont toujours aucune écriture.
grant select, insert, update, delete on public.notif_reglages, public.notif_appareils, public.notif_rappels to service_role;

-- ===== 3. Fonctions appelées par l'appli (connecté obligatoire) =====
-- 3a. Activer : réglages + cet appareil (au plus 10 appareils par compte : les plus anciens sont retirés)
create or replace function public.activer_notifications(p_heure smallint, p_fuseau text, p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'non connecté' using errcode = '28000'; end if;
  if p_heure is null or p_heure not between 0 and 23 then raise exception 'heure_invalide' using errcode = 'P0001'; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_fuseau) then raise exception 'fuseau_invalide' using errcode = 'P0001'; end if;
  -- Services Web Push reconnus seulement (même règle que la contrainte de la table et que l'Edge Function) : le nom de domaine doit être EXACT et suivi de « / »
  if p_endpoint is null or char_length(p_endpoint) > 1000 or p_endpoint !~* '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com)(:443)?/' then raise exception 'endpoint_invalide' using errcode = 'P0001'; end if;
  insert into public.notif_reglages (user_id, actif, heure, fuseau, maj_le) values (uid, true, p_heure, p_fuseau, now())
    on conflict (user_id) do update set actif = true, heure = excluded.heure, fuseau = excluded.fuseau, maj_le = now();
  -- Un appareil appartient au dernier compte qui l'enregistre (même navigateur, autre compte)
  insert into public.notif_appareils (user_id, endpoint, p256dh, auth) values (uid, p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update set user_id = uid, p256dh = excluded.p256dh, auth = excluded.auth;
  delete from public.notif_appareils where user_id = uid and id not in (
    select id from public.notif_appareils where user_id = uid order by cree_le desc limit 10);
end;
$$;

-- 3b. Changer l'heure (ou le fuseau)
create or replace function public.regler_notifications(p_heure smallint, p_fuseau text) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'non connecté' using errcode = '28000'; end if;
  if p_heure is null or p_heure not between 0 and 23 then raise exception 'heure_invalide' using errcode = 'P0001'; end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_fuseau) then raise exception 'fuseau_invalide' using errcode = 'P0001'; end if;
  update public.notif_reglages set heure = p_heure, fuseau = p_fuseau, maj_le = now() where user_id = uid;
end;
$$;

-- 3c. Remplacer la liste des rappels à notifier par celle de l'appareil : [{ "soin_id", "date" (AAAA-MM-JJ), "titre", "animal" }, …] (300 au plus)
--     Un rappel dont la date change redevient « à envoyer » ; un rappel inchangé garde son état d'envoi.
create or replace function public.remplacer_rappels_notif(p_rappels jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid()); n integer;
begin
  if uid is null then raise exception 'non connecté' using errcode = '28000'; end if;
  if not exists (select 1 from public.notif_reglages where user_id = uid and actif) then raise exception 'notifications_inactives' using errcode = 'P0001'; end if;
  if p_rappels is null or jsonb_typeof(p_rappels) <> 'array' or jsonb_array_length(p_rappels) > 300 then raise exception 'liste_invalide' using errcode = 'P0001'; end if;
  -- Les lignes valides de la liste envoyée (tailles bornées) : le même filtre sert à la suppression et à l'écriture
  delete from public.notif_rappels where user_id = uid and soin_id not in (
    select left(r.soin_id, 80) from jsonb_to_recordset(p_rappels) as r(soin_id text, date date, titre text, animal text)
    where coalesce(r.soin_id, '') <> '' and r.date is not null and coalesce(r.titre, '') <> '' and coalesce(r.animal, '') <> '');
  insert into public.notif_rappels (user_id, soin_id, date, titre, animal)
    select uid, left(r.soin_id, 80), r.date, left(r.titre, 120), left(r.animal, 80)
    from jsonb_to_recordset(p_rappels) as r(soin_id text, date date, titre text, animal text)
    where coalesce(r.soin_id, '') <> '' and r.date is not null and coalesce(r.titre, '') <> '' and coalesce(r.animal, '') <> ''
    on conflict (user_id, soin_id) do update set
      envoye_le = case when public.notif_rappels.date = excluded.date then public.notif_rappels.envoye_le else null end,
      date = excluded.date, titre = excluded.titre, animal = excluded.animal;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- 3d. Désactiver : EFFACE réglages, appareils et rappels de ce compte
create or replace function public.desactiver_notifications() returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'non connecté' using errcode = '28000'; end if;
  delete from public.notif_rappels  where user_id = uid;
  delete from public.notif_appareils where user_id = uid;
  delete from public.notif_reglages where user_id = uid;
end;
$$;

-- 3e. Retirer CET appareil (déconnexion) ; s'il n'en reste aucun, tout le reste est effacé aussi
create or replace function public.retirer_appareil(p_endpoint text) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'non connecté' using errcode = '28000'; end if;
  delete from public.notif_appareils where user_id = uid and endpoint = p_endpoint;
  if not exists (select 1 from public.notif_appareils where user_id = uid) then
    delete from public.notif_rappels  where user_id = uid;
    delete from public.notif_reglages where user_id = uid;
  end if;
end;
$$;

revoke execute on function public.activer_notifications(smallint, text, text, text, text), public.regler_notifications(smallint, text),
  public.remplacer_rappels_notif(jsonb), public.desactiver_notifications(), public.retirer_appareil(text) from public, anon;
grant execute on function public.activer_notifications(smallint, text, text, text, text), public.regler_notifications(smallint, text),
  public.remplacer_rappels_notif(jsonb), public.desactiver_notifications(), public.retirer_appareil(text) to authenticated;

-- 3f. Notification de test : au plus 5 par heure et par compte. Appelée SEULEMENT par l'Edge Function (clé de service), après avoir vérifié le jeton de l'utilisateur.
create or replace function public.reserver_test_notif(p_user uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare recents timestamptz[];
begin
  select coalesce(array_agg(t), '{}') into recents from public.notif_reglages r, unnest(r.tests_le) as t
    where r.user_id = p_user and t > now() - interval '1 hour';
  if not exists (select 1 from public.notif_reglages where user_id = p_user and actif) then return false; end if;
  if coalesce(array_length(recents, 1), 0) >= 5 then return false; end if;
  update public.notif_reglages set tests_le = recents || now() where user_id = p_user;
  return true;
end;
$$;
revoke execute on function public.reserver_test_notif(uuid) from public, anon, authenticated;
grant execute on function public.reserver_test_notif(uuid) to service_role;

-- ===== 4. Entretien (chaque nuit) : rappels passés depuis plus de 7 jours effacés =====
create or replace function public.entretien_notif() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.notif_rappels where date < current_date - 7;
end;
$$;
revoke execute on function public.entretien_notif() from public, anon, authenticated;

-- ===== 5. Tâches planifiées (pg_cron + pg_net) =====
-- L'appel horaire à l'Edge Function lit son secret dans Vault : il n'est PAS dans ce fichier. Créez-le une fois, dans l'éditeur SQL (pas dans le dépôt) :
--     select vault.create_secret('<le même texte que le secret CRON_SECRET de la fonction>', 'rappels_cron_secret');
-- (voir NOTIFICATIONS.md). Tant que ce secret n'existe pas, la tâche horaire n'est pas créée et le script le dit.
do $$
begin
  create extension if not exists pg_cron;
  create extension if not exists pg_net with schema extensions;
  perform cron.unschedule(jobid) from cron.job where jobname in ('carnetpatte-notif-entretien', 'carnetpatte-notif-envoi');
  perform cron.schedule('carnetpatte-notif-entretien', '41 3 * * *', 'select public.entretien_notif()');
  if exists (select 1 from vault.decrypted_secrets where name = 'rappels_cron_secret') then
    perform cron.schedule('carnetpatte-notif-envoi', '0 * * * *', $job$
      select net.http_post(
        url := 'https://tiqtmoyxxqzabgaaiwfa.supabase.co/functions/v1/rappels-push',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'rappels_cron_secret' limit 1)),
        body := '{}'::jsonb, timeout_milliseconds := 20000);
    $job$);
  else
    raise notice 'Secret Vault « rappels_cron_secret » absent : la tâche horaire d''envoi n''est pas créée. Créez le secret (voir l''en-tête de la section 5), puis relancez ce script.';
  end if;
exception when others then
  raise notice 'pg_cron / pg_net / vault indisponible (%) : activez les extensions « pg_cron » et « pg_net » dans Database → Extensions, puis relancez ce script.', sqlerrm;
end;
$$;
