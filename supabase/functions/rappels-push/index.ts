// Edge Function « rappels-push » : envoie les notifications de rappels (Web Push). Appelée chaque heure par pg_cron (supabase/etape5.sql).
//
// SECRETS (Supabase → Edge Functions → Secrets, ou `supabase secrets set`), JAMAIS dans le dépôt :
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUJET (mailto:… ou https://…), CRON_SECRET (le même texte que le secret Vault « rappels_cron_secret »).
//   SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont fournis par Supabase à la fonction.
// DÉPLOIEMENT : `supabase functions deploy rappels-push --no-verify-jwt` (l'appelant s'authentifie par CRON_SECRET, pas par un jeton d'utilisateur). Voir NOTIFICATIONS.md.
//
// Stocke et lit le strict minimum (supabase/etape5.sql). Aucune donnée n'est écrite dans les journaux : seulement des nombres.

import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import { appareilDisparu, composerNotification, endpointAutorise, heureLocale, memeSecret, rappelsAEnvoyer } from './logique.js';

// Le site appelle la fonction depuis le navigateur pour la notification de test : l'accès est protégé par le jeton de l'utilisateur, pas par l'origine
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reponse = (corps: unknown, status = 200) => new Response(JSON.stringify(corps), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const jourISO = (d: Date) => d.toISOString().slice(0, 10);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return reponse({ erreur: 'méthode' }, 405);
  const appelHoraire = memeSecret(req.headers.get('x-cron-secret') ?? '', Deno.env.get('CRON_SECRET') ?? '');
  const jeton = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!appelHoraire && !jeton) return reponse({ erreur: 'non autorisé' }, 401);

  const publique = Deno.env.get('VAPID_PUBLIC_KEY'); const privee = Deno.env.get('VAPID_PRIVATE_KEY'); const sujet = Deno.env.get('VAPID_SUJET');
  if (!publique || !privee || !sujet) return reponse({ erreur: 'clés VAPID absentes' }, 500);
  webpush.setVapidDetails(sujet, publique, privee);

  const base = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  if (!appelHoraire) {
    // Notification de test : jeton de l'utilisateur vérifié par Supabase ; envoi à SES appareils seulement ; 5 essais par heure (reserver_test_notif)
    const corps = await req.json().catch(() => ({}));
    if (corps?.test !== true) return reponse({ erreur: 'non autorisé' }, 401);
    const { data: u, error: erreurJeton } = await base.auth.getUser(jeton);
    if (erreurJeton || !u?.user) return reponse({ erreur: 'non autorisé' }, 401);
    const { data: permis } = await base.rpc('reserver_test_notif', { p_user: u.user.id });
    if (permis !== true) return reponse({ erreur: 'trop_de_tests' }, 429);
    const { data: siens } = await base.from('notif_appareils').select('id, endpoint, p256dh, auth').eq('user_id', u.user.id);
    if (!siens?.length) return reponse({ erreur: 'aucun_appareil' }, 404);
    const charge = JSON.stringify({ titre: 'Notification de test', corps: 'Tout fonctionne : vous recevrez vos rappels le jour J.', url: '#/animaux/rappels', tag: 'test' });
    let envoyes = 0; let echecs = 0;
    for (const a of siens) {
      if (!endpointAutorise(a.endpoint)) { await base.from('notif_appareils').delete().eq('id', a.id); continue; }
      try {
        await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, charge, { TTL: 600, urgency: 'high' });
        envoyes++;
      } catch (e) {
        if (appareilDisparu((e as { statusCode?: number }).statusCode ?? 0)) await base.from('notif_appareils').delete().eq('id', a.id); else echecs++;
      }
    }
    return reponse({ envoyes, echecs });
  }
  const maintenant = new Date();
  // Marge d'un jour de chaque côté : selon le fuseau, « aujourd'hui » peut être hier ou demain en UTC
  const hier = jourISO(new Date(maintenant.getTime() - 86400000)); const demain = jourISO(new Date(maintenant.getTime() + 86400000));
  const { data: rappels, error } = await base.from('notif_rappels').select('user_id, soin_id, date, titre, animal, envoye_le')
    .is('envoye_le', null).gte('date', hier).lte('date', demain).limit(5000);
  if (error) return reponse({ erreur: 'lecture' }, 500);
  const ids = [...new Set((rappels ?? []).map((r) => r.user_id))];
  if (!ids.length) return reponse({ comptes: 0, envoyes: 0 });

  const [{ data: reglages }, { data: appareils }] = await Promise.all([
    base.from('notif_reglages').select('user_id, actif, heure, fuseau').in('user_id', ids).eq('actif', true),
    base.from('notif_appareils').select('id, user_id, endpoint, p256dh, auth').in('user_id', ids),
  ]);

  let envoyes = 0; let comptes = 0; let retires = 0; let echecs = 0; let refuses = 0;
  for (const r of reglages ?? []) {
    const aEnvoyer = rappelsAEnvoyer(r, (rappels ?? []).filter((x) => x.user_id === r.user_id), maintenant);
    const siens = (appareils ?? []).filter((a) => a.user_id === r.user_id);
    if (!aEnvoyer.length || !siens.length) continue;
    const charge = JSON.stringify(composerNotification(aEnvoyer, heureLocale(maintenant, r.fuseau).jour));
    let reussi = false;
    for (const a of siens) {
      // Jamais d'appel vers une adresse qui n'est pas un vrai service Web Push (la base l'interdit déjà : double contrôle) ; la ligne douteuse est supprimée
      if (!endpointAutorise(a.endpoint)) { await base.from('notif_appareils').delete().eq('id', a.id); refuses++; continue; }
      try {
        await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, charge, { TTL: 6 * 3600, urgency: 'normal' });
        reussi = true; envoyes++;
      } catch (e) {
        if (appareilDisparu((e as { statusCode?: number }).statusCode ?? 0)) { await base.from('notif_appareils').delete().eq('id', a.id); retires++; } else echecs++;
      }
    }
    if (reussi) {
      comptes++;
      await base.from('notif_rappels').update({ envoye_le: maintenant.toISOString() }).eq('user_id', r.user_id).in('soin_id', aEnvoyer.map((x) => x.soin_id));
    }
  }
  return reponse({ comptes, envoyes, retires, echecs, refuses });
});
