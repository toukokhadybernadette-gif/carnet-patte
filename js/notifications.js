// Notifications de rappels (Web Push), pour les comptes connectés (gratuit et Premium). Le serveur (Edge Function « rappels-push » + pg_cron,
// supabase/etape5.sql) envoie la notification le jour du rappel, à l'heure choisie (9 h par défaut).
//
// Ce que ce fichier envoie au serveur, et SEULEMENT si les notifications sont activées sur cet appareil : l'heure choisie, le fuseau, l'adresse d'envoi
// du navigateur (indispensable au Web Push), et pour chaque rappel à venir : sa date, son titre et le nom de l'animal. Jamais de notes, de photos, de poids.
// Rien n'est demandé au navigateur au chargement : la permission n'est demandée qu'au clic sur « Activer les notifications ».

import { clientSupabase, estConfigure, utilisateur } from './compte.js';
import { VAPID_PUBLIQUE } from './notifications-config.js';
import { estInstallee } from './pwa.js';
import * as storage from './storage.js';

const CLE = 'carnetpatte.notif'; // état sur CET appareil : { actif, heure, endpoint, derniere (empreinte de la liste déjà envoyée), aSupprimer }
export const HEURE_PAR_DEFAUT = 9;
const MAX_RAPPELS = 300; // plafond du serveur

const lire = () => { try { return JSON.parse(localStorage.getItem(CLE)) ?? {}; } catch { return {}; } };
const ecrire = (changements) => { try { localStorage.setItem(CLE, JSON.stringify({ ...lire(), ...changements })); } catch { /* stockage bloqué */ } };
const oublier = () => { try { localStorage.removeItem(CLE); } catch { /* stockage bloqué */ } };

export const etatLocal = () => lire();
/** Les réglages de notifications existent-ils sur ce site ? (comptes configurés ET clé publique renseignée) */
export const disponible = () => estConfigure() && VAPID_PUBLIQUE.length > 20;

const surIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const supporte = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/**
 * Où en est cet appareil ?
 *  'ios-installer' : iPhone/iPad, appli pas encore sur l'écran d'accueil (Safari ne permet les notifications qu'aux applis installées, iOS 16.4+)
 *  'ios-ancien'    : appli installée mais iOS trop ancien (avant 16.4)
 *  'non-supporte'  : navigateur sans notifications
 *  'refuse'        : permission refusée dans les réglages du navigateur
 *  'pret'          : on peut activer
 */
export function situation() {
  if (surIos() && !estInstallee()) return 'ios-installer';
  if (!supporte()) return surIos() ? 'ios-ancien' : 'non-supporte';
  if (Notification.permission === 'denied') return 'refuse';
  return 'pret';
}

const fuseau = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris'; } catch { return 'Europe/Paris'; } };
const versOctets = (b64) => { const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };

async function abonnementActuel() {
  if (!supporte()) return null;
  try { return await (await navigator.serviceWorker.ready).pushManager.getSubscription(); } catch { return null; }
}

/** Les notifications sont-elles VRAIMENT actives ici ? (réglage local + permission accordée + abonnement présent) */
export async function sontActives() {
  if (!lire().actif || !supporte() || Notification.permission !== 'granted') return false;
  return Boolean(await abonnementActuel());
}

/** Rappels à notifier : à venir (aujourd'hui compris), non traités, d'un animal qui existe. */
export async function rappelsANotifier() {
  const { titreSoin } = await import('../modules/animaux/commun.js');
  const { aujourdhui } = await import('./utils.js');
  const animaux = new Map(storage.lister('animaux').map((a) => [a.id, a]));
  const auj = aujourdhui();
  return storage.lister('soins')
    .filter((s) => s.rappel && !s.rappelFait && s.rappel >= auj && animaux.has(s.animalId))
    .map((s) => ({ soin_id: String(s.id), date: s.rappel, titre: titreSoin(s), animal: animaux.get(s.animalId).nom }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, MAX_RAPPELS);
}

/** Envoie au serveur la liste à jour des rappels (seulement si elle a changé depuis le dernier envoi). */
export async function synchroniserRappels({ force = false } = {}) {
  const local = lire();
  if (!local.actif || !(await utilisateur())) return false;
  const liste = await rappelsANotifier();
  const empreinte = JSON.stringify(liste);
  if (!force && local.derniere === empreinte && !local.erreurSynchro) return false;
  try {
    const { error } = await (await clientSupabase()).rpc('remplacer_rappels_notif', { p_rappels: liste });
    if (error) throw error;
  } catch (e) {
    // L'échec est GARDÉ (et montré dans la carte) : avant, il disparaissait en silence et on croyait les rappels envoyés
    ecrire({ erreurSynchro: String(e?.code ? `${e.code} ${e.message ?? ''}` : (e?.message ?? e)).trim().slice(0, 160), derniere: null });
    throw e;
  }
  ecrire({ derniere: empreinte, erreurSynchro: null, synchroLe: Date.now(), synchroNb: liste.length });
  return true;
}

/**
 * Envoie tout de suite une notification de test à CET utilisateur (ses propres appareils seulement ; quelques essais par heure, contrôlé par le serveur).
 * Envoie d'abord la liste des rappels, pour que le test vérifie aussi ce chemin. Retourne { envoyes, rappels, erreurSynchro }.
 */
export async function envoyerTest() {
  if (!(await utilisateur())) throw new Error('non connecté');
  let erreurSynchro = null;
  try { await synchroniserRappels({ force: true }); } catch (e) { erreurSynchro = e; }
  const { data, error } = await (await clientSupabase()).functions.invoke('rappels-push', { body: { test: true } });
  if (error) {
    const statut = error.context?.status;
    if (statut === 429) throw new Error('trop_de_tests');
    if (statut === 404) throw new Error('aucun_appareil');
    throw error;
  }
  if (!data?.envoyes) throw new Error('envoi_refuse');
  return { envoyes: data.envoyes, rappels: lire().synchroNb ?? 0, erreurSynchro };
}

/** À appeler au clic : demande la permission, enregistre cet appareil, envoie les rappels. Lève une erreur claire sinon. */
export async function activer(heure = HEURE_PAR_DEFAUT) {
  if (!disponible()) throw new Error('non configuré');
  if (situation() !== 'pret') throw new Error('non_pret');
  if (!(await utilisateur())) throw new Error('non connecté');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('permission_refusee');
  const inscription = await navigator.serviceWorker.ready;
  const abonnement = (await inscription.pushManager.getSubscription())
    ?? await inscription.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: versOctets(VAPID_PUBLIQUE) });
  const { endpoint, keys } = abonnement.toJSON();
  const { error } = await (await clientSupabase()).rpc('activer_notifications', { p_heure: Number(heure), p_fuseau: fuseau(), p_endpoint: endpoint, p_p256dh: keys?.p256dh, p_auth: keys?.auth });
  if (error) { try { await abonnement.unsubscribe(); } catch { /* tant pis */ } throw error; }
  ecrire({ actif: true, heure: Number(heure), endpoint, derniere: null, aSupprimer: false });
  suivreLesChangements();
  await synchroniserRappels({ force: true });
}

/** Change l'heure d'envoi (heure entière). */
export async function changerHeure(heure) {
  const { error } = await (await clientSupabase()).rpc('regler_notifications', { p_heure: Number(heure), p_fuseau: fuseau() });
  if (error) throw error;
  ecrire({ heure: Number(heure) });
}

/** Désactive : l'appareil cesse de recevoir tout de suite, puis le serveur EFFACE réglages, appareils et rappels du compte. */
export async function desactiver() {
  const abonnement = await abonnementActuel();
  try { await abonnement?.unsubscribe(); } catch { /* déjà retiré */ }
  ecrire({ actif: false, aSupprimer: true, derniere: null });
  const { error } = await (await clientSupabase()).rpc('desactiver_notifications');
  if (error) throw error; // l'appareil est déjà silencieux ; la suppression sera retentée au prochain lancement (demarrer)
  oublier();
}

/** Déconnexion : on retire cet appareil du serveur, puis on oublie tout ici. Sans réseau, le serveur nettoiera l'appareil à son prochain refus. */
export async function retirerCetAppareil() {
  const local = lire();
  const abonnement = await abonnementActuel();
  const endpoint = local.endpoint ?? abonnement?.endpoint;
  try { await abonnement?.unsubscribe(); } catch { /* déjà retiré */ }
  try { if (endpoint) await (await clientSupabase()).rpc('retirer_appareil', { p_endpoint: endpoint }); } catch { /* hors connexion */ }
  oublier();
}

/** Le compte a été supprimé (le serveur a tout effacé en cascade) : on oublie l'abonnement ici. */
export async function oublierApresSuppressionCompte() {
  try { await (await abonnementActuel())?.unsubscribe(); } catch { /* déjà retiré */ }
  oublier();
}

let minuteur = null;
let suivi = false;
/** Envoie la liste au serveur dès qu'un rappel change (soin ajouté, fait, supprimé) ou qu'on revient sur l'appli ; une seule fois par chargement de la page. */
function suivreLesChangements() {
  if (suivi) return;
  suivi = true;
  const envoyer = () => synchroniserRappels().catch(() => { /* hors connexion : réessayé au prochain changement */ });
  window.addEventListener('donnees-modifiees', () => { clearTimeout(minuteur); minuteur = setTimeout(envoyer, 2000); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') envoyer(); });
  window.addEventListener('online', envoyer);
}

/** Lancé au démarrage si les notifications sont actives (ou si une désactivation reste à terminer). */
export function demarrer() {
  const local = lire();
  if (local.aSupprimer) { desactiver().catch(() => {}); return; } // une désactivation n'avait pas pu effacer le serveur
  if (!local.actif) return;
  synchroniserRappels().catch(() => { /* hors connexion : réessayé au prochain changement */ });
  suivreLesChangements();
}
