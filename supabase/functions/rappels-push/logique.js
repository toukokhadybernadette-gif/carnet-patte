// Logique PURE de l'envoi des notifications de rappels (aucun réseau, aucune base) : testée par tests/test-notifications.mjs.
// index.ts s'occupe seulement de lire la base, d'appeler Web Push et de marquer les rappels envoyés.

/** Jour (AAAA-MM-JJ) et heure (0-23) qu'il est dans `fuseau` à l'instant `maintenant`. Fuseau inconnu : Europe/Paris. */
export function heureLocale(maintenant, fuseau) {
  let f;
  try { f = new Intl.DateTimeFormat('en-CA', { timeZone: fuseau, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }); } catch { f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }); }
  const p = Object.fromEntries(f.formatToParts(maintenant).map((x) => [x.type, x.value]));
  return { jour: `${p.year}-${p.month}-${p.day}`, heure: Number(p.hour) % 24 };
}

/**
 * Les rappels à envoyer maintenant à UN compte : le jour du rappel, à partir de l'heure choisie (« à partir de » et non « pile » :
 * si une heure d'envoi a échoué, la suivante rattrape), jamais deux fois (envoye_le), jamais si les notifications sont désactivées.
 */
export function rappelsAEnvoyer(reglages, rappels, maintenant = new Date()) {
  if (!reglages?.actif) return [];
  const { jour, heure } = heureLocale(maintenant, reglages.fuseau);
  if (heure < reglages.heure) return [];
  return rappels.filter((r) => r.date === jour && !r.envoye_le);
}

const coupe = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Texte de la notification : un rappel = « titre » + « pour Animal » ; plusieurs = un seul message qui les résume. */
export function composerNotification(rappels, jour) {
  const url = '#/animaux/rappels';
  const tag = `rappels-${jour}`;
  if (rappels.length === 1) return { titre: coupe(rappels[0].titre, 80), corps: `Rappel du jour pour ${coupe(rappels[0].animal, 60)}`, url, tag };
  const lignes = rappels.slice(0, 4).map((r) => `${coupe(r.titre, 40)} · ${coupe(r.animal, 30)}`);
  if (rappels.length > 4) lignes.push(`et ${rappels.length - 4} autre${rappels.length - 4 > 1 ? 's' : ''}`);
  return { titre: `${rappels.length} rappels aujourd'hui`, corps: lignes.join('\n'), url, tag };
}

/** Le service de notification dit que l'appareil n'existe plus (désinstallé, permission retirée) : on l'oublie. */
export const appareilDisparu = (statut) => statut === 404 || statut === 410;

const SERVICES_PUSH = ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com'];

/**
 * L'adresse d'envoi d'un appareil est-elle celle d'un VRAI service Web Push (Apple, Google, Mozilla, Microsoft) ?
 * Le serveur ne doit jamais appeler une adresse quelconque (SSRF) : https, aucun identifiant, port 443, nom de domaine EXACT
 * (ou un sous-domaine de notify.windows.com). Même règle que supabase/etape5.sql (contrainte de la table et fonction activer_notifications).
 */
export function endpointAutorise(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) return false;
  const h = u.hostname.toLowerCase();
  // Le nom de domaine, tel qu'il est ÉCRIT, doit être suivi d'un « / » (ou de « :443/ ») : refuse l'antislash, le « @ » et toute écriture que le navigateur lirait autrement
  const ecrit = endpoint.toLowerCase();
  if (!ecrit.startsWith(`https://${h}/`) && !ecrit.startsWith(`https://${h}:443/`)) return false;
  return SERVICES_PUSH.includes(h) || (h.endsWith('.notify.windows.com') && /^([a-z0-9-]+\.)+notify\.windows\.com$/.test(h));
}

/** Comparaison en temps constant (secret de l'appel horaire). */
export function memeSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
