-- Vérification de l'étape 5 (lecture seule) : à lancer dans le SQL Editor après etape5.sql, et à me copier-coller le résultat si un doute.

-- 1. RLS activée sur les trois tables (rowsecurity doit valoir true)
select tablename, rowsecurity from pg_tables where schemaname = 'public' and tablename in ('notif_reglages', 'notif_appareils', 'notif_rappels') order by 1;

-- 2. Les règles : UNE seule par table (select), pour « authenticated » ; aucune règle d'écriture (insert, update, delete)
select tablename, policyname, cmd, roles from pg_policies where schemaname = 'public' and tablename in ('notif_reglages', 'notif_appareils', 'notif_rappels') order by tablename, cmd;

-- 3. Les droits : RIEN pour anon ; authenticated = select seulement
select table_name, grantee, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and table_name in ('notif_reglages', 'notif_appareils', 'notif_rappels') and grantee in ('anon', 'authenticated')
order by table_name, grantee, privilege_type;

-- 3 bis. Le serveur d'envoi (service_role) a les 4 droits (select, insert, update, delete) sur les 3 tables : 12 lignes attendues
select table_name, grantee, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and table_name in ('notif_reglages', 'notif_appareils', 'notif_rappels') and grantee = 'service_role' and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
order by table_name, privilege_type;

-- 4. Qui peut appeler les fonctions : les 5 fonctions de l'appli = authenticated seulement (anon = false) ; entretien_notif = personne
select p.proname as fonction, r.rolname as role, has_function_privilege(r.oid, p.oid, 'execute') as peut_executer
from pg_proc p cross join pg_roles r
where p.pronamespace = 'public'::regnamespace
  and p.proname in ('activer_notifications', 'regler_notifications', 'remplacer_rappels_notif', 'desactiver_notifications', 'retirer_appareil', 'entretien_notif')
  and r.rolname in ('anon', 'authenticated')
order by p.proname, r.rolname;

-- 5. Les suppressions en cascade : les trois tables doivent être liées à auth.users avec « on delete cascade » (confdeltype = 'c')
select conrelid::regclass as table, confrelid::regclass as vers, confdeltype
from pg_constraint where contype = 'f' and conrelid in ('public.notif_reglages'::regclass, 'public.notif_appareils'::regclass, 'public.notif_rappels'::regclass);

-- 6. Les tâches planifiées : « carnetpatte-notif-entretien » (nuit) et « carnetpatte-notif-envoi » (toutes les heures), actives = true
select jobname, schedule, active from cron.job where jobname like 'carnetpatte-notif-%' order by jobname;

-- 7. Le secret de l'appel horaire existe (doit valoir true ; la valeur elle-même n'est JAMAIS affichée ici)
select exists (select 1 from vault.decrypted_secrets where name = 'rappels_cron_secret') as secret_present;

-- 8. Les extensions nécessaires (2 lignes : pg_cron et pg_net)
select extname from pg_extension where extname in ('pg_cron', 'pg_net') order by 1;

-- 9. Les derniers appels de l'envoi horaire (statut 200 attendu ; vide tant que la tâche n'a pas encore tourné)
select id, status_code, created from net._http_response order by created desc limit 5;

-- 10. Combien de lignes de notification existent (sans rien afficher de leur contenu)
select (select count(*) from public.notif_reglages) as comptes_actifs, (select count(*) from public.notif_appareils) as appareils, (select count(*) from public.notif_rappels) as rappels;

-- 11. Après avoir DÉSACTIVÉ les notifications avec un compte de test : ses trois comptes doivent revenir à 0 (remplacez l'adresse dans l'éditeur seulement, pas dans le fichier du dépôt)
-- select (select count(*) from public.notif_reglages  where user_id = (select id from auth.users where email = 'VOTRE@ADRESSE')) as reglages,
--        (select count(*) from public.notif_appareils where user_id = (select id from auth.users where email = 'VOTRE@ADRESSE')) as appareils,
--        (select count(*) from public.notif_rappels   where user_id = (select id from auth.users where email = 'VOTRE@ADRESSE')) as rappels;

-- 12. La contrainte sur les adresses d'envoi : la définition doit citer web.push.apple.com, fcm.googleapis.com, updates.push.services.mozilla.com et notify.windows.com
select conname, pg_get_constraintdef(oid) as regle from pg_constraint where conrelid = 'public.notif_appareils'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%endpoint%';
