// Test « notifications » : notifications de rappels (Web Push) pour les comptes connectés.
// Aucun vrai serveur : un FAUX serveur Supabase (connexion + fonctions de supabase/etape5.sql) et un FAUX Web Push (permission, abonnement) injecté dans la page.
// Vérifie : invisible sans clé publique · jamais de demande de permission au chargement · seulement pour un compte connecté · iPhone : guide d'installation (iOS 16.4+) ·
// activation (permission au clic, appareil + heure 9 h par défaut + fuseau, liste minimale : date, titre, nom de l'animal, JAMAIS de notes) · changement d'heure ·
// mise à jour de la liste quand un rappel change · désactivation = suppression côté serveur (et nouvel essai si le serveur était injoignable) · déconnexion retire l'appareil ·
// la logique d'envoi du serveur (fuseaux, « le jour du rappel, à partir de l'heure », jamais deux fois) · SQL (RLS, rien pour anon) · aucune clé privée dans le site · Confidentialité · écrans 375 px · accessibilité.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ouvrirEdge, dort, jour } from './outil-cdp.mjs';
import { listerFichiers } from '../outils/preparer-sw.mjs';
import { heureLocale, rappelsAEnvoyer, composerNotification, appareilDisparu, memeSecret, endpointAutorise } from '../supabase/functions/rappels-push/logique.js';

const [S, , TAG] = process.argv.slice(2);
const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { send, ev, log, verifier, texte, ecran, aller, axe, fin, taille, controler, erreurs } = await ouvrirEdge({ sortie: S, balise: TAG, port: +(process.env.PORT || 9370) });

// ===== A. Logique d'envoi du serveur (sans réseau) =====
log('--- A. Logique d’envoi du serveur ---');
const t0 = new Date('2026-12-10T07:30:00Z'); // 8 h 30 à Paris, 20 h 30 à Auckland (déjà le 10), 23 h 30 la veille à New York
verifier(JSON.stringify(heureLocale(t0, 'Europe/Paris')) === '{"jour":"2026-12-10","heure":8}', 'heure locale à Paris (hiver, UTC+1)');
verifier(JSON.stringify(heureLocale(t0, 'Pacific/Auckland')) === '{"jour":"2026-12-10","heure":20}', 'heure locale à Auckland : même jour, heure différente');
verifier(JSON.stringify(heureLocale(t0, 'America/New_York')) === '{"jour":"2026-12-10","heure":2}', 'heure locale à New York');
verifier(JSON.stringify(heureLocale(new Date('2026-12-10T23:30:00Z'), 'Europe/Paris')) === '{"jour":"2026-12-11","heure":0}', 'minuit passé à Paris : le jour change');
verifier(heureLocale(t0, 'Fuseau/Inconnu').heure === 8, 'fuseau inconnu : repli sur Paris, sans erreur');
const r = (id, date, extra = {}) => ({ soin_id: id, date, titre: `Vaccin ${id}`, animal: 'Moka', envoye_le: null, ...extra });
const reg = { actif: true, heure: 9, fuseau: 'Europe/Paris' };
verifier(rappelsAEnvoyer(reg, [r('a', '2026-12-10')], t0).length === 0, '8 h 30, heure choisie 9 h : rien n’est envoyé');
verifier(rappelsAEnvoyer(reg, [r('a', '2026-12-10')], new Date('2026-12-10T08:00:00Z')).length === 1, '9 h pile : le rappel du jour est envoyé');
verifier(rappelsAEnvoyer(reg, [r('a', '2026-12-10')], new Date('2026-12-10T15:00:00Z')).length === 1, 'envoi manqué à 9 h : rattrapé à l’heure suivante, le même jour');
verifier(rappelsAEnvoyer(reg, [r('a', '2026-12-09'), r('b', '2026-12-11')], new Date('2026-12-10T08:00:00Z')).length === 0, 'seulement LE JOUR du rappel (ni la veille, ni le lendemain)');
verifier(rappelsAEnvoyer(reg, [r('a', '2026-12-10', { envoye_le: '2026-12-10T08:00:01Z' })], new Date('2026-12-10T10:00:00Z')).length === 0, 'jamais deux fois (envoye_le déjà posé)');
verifier(rappelsAEnvoyer({ ...reg, actif: false }, [r('a', '2026-12-10')], new Date('2026-12-10T10:00:00Z')).length === 0, 'notifications désactivées : rien');
verifier(rappelsAEnvoyer({ actif: true, heure: 9, fuseau: 'Pacific/Auckland' }, [r('a', '2026-12-10')], t0).length === 1, 'chacun son fuseau : 20 h 30 à Auckland, après 9 h, le 10');
const un = composerNotification([r('a', '2026-12-10', { titre: 'Vaccin — CHPPiL', animal: 'Moka' })], '2026-12-10');
verifier(un.titre === 'Vaccin — CHPPiL' && un.corps.includes('Moka') && un.url === '#/animaux/rappels' && un.tag === 'rappels-2026-12-10', 'un rappel : titre du rappel, nom de l’animal, ouvre la page Rappels');
const six = composerNotification(Array.from({ length: 6 }, (_, i) => r(`x${i}`, '2026-12-10')), '2026-12-10');
verifier(six.titre === '6 rappels aujourd\'hui' && six.corps.includes('et 2 autres') && six.corps.split('\n').length === 5, 'six rappels : UN seul message qui les résume');
verifier(appareilDisparu(410) && appareilDisparu(404) && !appareilDisparu(500) && !appareilDisparu(201), 'appareil disparu : 404 et 410 seulement');
verifier(memeSecret('abc', 'abc') && !memeSecret('abc', 'abd') && !memeSecret('abc', 'ab') && !memeSecret('', '') && !memeSecret(undefined, 'a'), 'secret de l’appel horaire : comparaison stricte, un secret vide n’est jamais accepté');

// Les adresses d'envoi : seulement les vrais services Web Push (la même liste sert à la règle SQL, vérifiée plus bas)
const CAS_ENDPOINTS = [
  ['https://web.push.apple.com/QGxkjf8s', true], ['https://fcm.googleapis.com/fcm/send/abc:123', true], ['https://fcm.googleapis.com/wp/xyz', true],
  ['https://updates.push.services.mozilla.com/wpush/v2/gAAAA', true], ['https://wns2-par02p.notify.windows.com/w/?token=BQYAAA', true], ['https://par02p.notify.windows.com/w/?token=x', true],
  ['https://WEB.PUSH.APPLE.COM/x', true], ['https://web.push.apple.com:443/x', true],
  ['http://web.push.apple.com/x', false], ['https://web.push.apple.com.pirate.com/x', false], ['https://pirate.com/web.push.apple.com/x', false],
  ['https://web.push.apple.com@pirate.com/x', false], ['https://pirate.com@fcm.googleapis.com/x', false], ['https://fcm.googleapis.com:8443/x', false],
  ['https://notify.windows.com/x', false], ['https://pirate-notify.windows.com.pirate.com/x', false], ['https://xnotify.windows.com/x', false], ['https://windows.com/x', false],
  ['https://evilfcm.googleapis.com/x', false], ['https://googleapis.com/x', false], ['https://127.0.0.1/x', false], ['https://localhost/x', false],
  ['https://web.push.apple.com', false], ['https://fcm.googleapis.com\\@pirate.com/x', false], ['ftp://web.push.apple.com/x', false], ['', false], [null, false], [undefined, false], ['https://' + 'a'.repeat(1001), false],
];
const mauvaisJs = CAS_ENDPOINTS.filter(([e, ok]) => endpointAutorise(e) !== ok).map(([e]) => String(e).slice(0, 50));
verifier(mauvaisJs.length === 0, `adresses d'envoi : ${CAS_ENDPOINTS.length} cas (vrais services acceptés, domaines pièges refusés) en JavaScript${mauvaisJs.length ? ' → ' + mauvaisJs.join(' | ') : ''}`);

// ===== B. SQL et site (fichiers) =====
log('--- B. SQL et fichiers du site ---');
const sql = fs.readFileSync(path.join(RACINE, 'supabase/etape5.sql'), 'utf8');
for (const t of ['notif_reglages', 'notif_appareils', 'notif_rappels']) {
  verifier(new RegExp(`alter table public\\.${t}\\s+enable row level security`).test(sql), `RLS activée sur ${t}`);
  verifier(new RegExp(`${t}\\s*\\(?[^;]*references auth\\.users \\(id\\) on delete cascade`).test(sql.replace(/\n/g, ' ')), `${t} : effacée avec le compte (on delete cascade)`);
}
verifier(!/\bto anon\b/i.test(sql.replace(/revoke[^;]*;/gi, '')) && /revoke all on public\.notif_reglages, public\.notif_appareils, public\.notif_rappels from public, anon, authenticated/.test(sql), 'rien pour anon : droits retirés puis seulement « select » pour authenticated');
verifier(!/grant\s+(insert|update|delete|all)[^;]*to authenticated/i.test(sql), 'aucune écriture directe pour authenticated (tout passe par les fonctions)');
const regexSql = sql.match(/endpoint ~\* '([^']+)'/)?.[1];
const reSql = regexSql ? new RegExp(regexSql, 'i') : null;
const mauvaisSql = reSql ? CAS_ENDPOINTS.filter(([e, ok]) => (typeof e === 'string' && e.length <= 1000 && reSql.test(e)) !== ok).map(([e]) => String(e).slice(0, 50)) : ['règle introuvable'];
verifier(mauvaisSql.length === 0, `la règle SQL de etape5.sql donne les mêmes réponses que celle du serveur d'envoi sur les ${CAS_ENDPOINTS.length} cas${mauvaisSql.length ? ' → ' + mauvaisSql.join(' | ') : ''}`);
const ctrlSql = sql.match(/p_endpoint !~\* '([^']+)'/)?.[1];
verifier(ctrlSql === regexSql && /raise exception 'endpoint_invalide'/.test(sql), 'activer_notifications refuse un endpoint inconnu (« endpoint_invalide »), avec la MÊME règle que la contrainte de la table');
verifier(/endpoint text\s+not null unique check \(char_length\(endpoint\) <= 1000 and endpoint ~\*/.test(sql), 'la table notif_appareils refuse aussi toute adresse qui n’est pas un service Web Push (contrainte check)');
verifier(['web\\.push\\.apple\\.com', 'fcm\\.googleapis\\.com', 'updates\\.push\\.services\\.mozilla\\.com', 'notify\\.windows\\.com'].every((h) => (regexSql ?? '').includes(h)), 'les 4 services sont dans la règle SQL : Apple, Google, Mozilla, Microsoft');
const fonction0 = fs.readFileSync(path.join(RACINE, 'supabase/functions/rappels-push/index.ts'), 'utf8');
verifier(/endpointAutorise\(a\.endpoint\)/.test(fonction0) && fonction0.indexOf('endpointAutorise(a.endpoint)') < fonction0.indexOf('webpush.sendNotification'), 'Edge Function : l’adresse est contrôlée AVANT chaque envoi');
verifier(/revoke execute on function public\.activer_notifications[\s\S]*?from public, anon;/.test(sql) && /grant execute on function public\.activer_notifications[\s\S]*?to authenticated;/.test(sql), 'les fonctions de l’appli : authenticated seulement');
verifier(/revoke execute on function public\.entretien_notif\(\) from public, anon, authenticated/.test(sql), 'entretien_notif : personne');
verifier(/set search_path = ''/.test(sql) && !/search_path = public/.test(sql), 'fonctions security definer avec search_path vide');
verifier(!/BEGIN PRIVATE|VAPID_PRIVATE_KEY\s*=|vault\.create_secret\('[A-Za-z0-9_-]{16,}'/.test(sql), 'aucun secret écrit dans le SQL');
verifier(fs.existsSync(path.join(RACINE, 'supabase/verifier-etape5.sql')) && /rowsecurity/.test(fs.readFileSync(path.join(RACINE, 'supabase/verifier-etape5.sql'), 'utf8')), 'SQL de vérification présent');
const fichiersSite = listerFichiers(RACINE);
verifier(['js/notifications.js', 'js/notifications-config.js', 'modules/notifications/notifications.js', 'css/notifications.css'].every((f) => fichiersSite.includes(f)), 'les fichiers des notifications sont dans la liste du cache hors ligne');
verifier(!fichiersSite.some((f) => f.startsWith('supabase/')), 'le dossier supabase/ (SQL, fonctions) n’est pas publié sur le site');
const publie = fichiersSite.filter((f) => /\.(js|html|css|json|webmanifest|mjs)$/.test(f)).map((f) => [f, fs.readFileSync(path.join(RACINE, f), 'utf8')]);
verifier(!publie.some(([, c]) => /VAPID_PRIVATE|BEGIN (EC )?PRIVATE KEY|CRON_SECRET\s*=|service_role/.test(c.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''))), 'aucune clé privée, secret ni clé « service_role » dans les fichiers du site (hors commentaires)');
const config = fs.readFileSync(path.join(RACINE, 'js/notifications-config.js'), 'utf8');
verifier(/export const VAPID_PUBLIQUE = '[A-Za-z0-9_-]*';/.test(config), 'js/notifications-config.js : une seule valeur, la clé publique (vide ou base64url)');
const sw = fs.readFileSync(path.join(RACINE, 'sw.js'), 'utf8');
verifier(/addEventListener\('push'/.test(sw) && /showNotification/.test(sw) && /addEventListener\('notificationclick'/.test(sw), 'sw.js : réception du push et clic sur la notification');
const fonction = fs.readFileSync(path.join(RACINE, 'supabase/functions/rappels-push/index.ts'), 'utf8');
verifier(/Deno\.env\.get\('VAPID_PRIVATE_KEY'\)/.test(fonction) && /memeSecret\(/.test(fonction) && !/console\.log\([^)]*(titre|animal|endpoint)/.test(fonction), 'Edge Function : clés lues dans les secrets, appel protégé, aucun contenu écrit dans les journaux');

// ===== C. Faux serveur Supabase et faux Web Push =====
const journal = [];
const serveur = { rpcEnPanne: false, rappels: null, actif: false, rappelsEnPanne: false, test: { statut: 200, appels: [] } };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const session = (email, expiresIn = 3600) => {
  const exp = Math.floor(Date.now() / 1000) + expiresIn;
  const user = { id: '11111111-2222-3333-4444-555555555555', aud: 'authenticated', role: 'authenticated', email, email_confirmed_at: new Date().toISOString(), app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, email, exp, aud: 'authenticated', role: 'authenticated' })}.signature`, token_type: 'bearer', expires_in: expiresIn, expires_at: exp, refresh_token: `refresh-${Date.now()}`, user };
};
const faux = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] ?? '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
  let corps = ''; req.on('data', (d) => { corps += d; });
  req.on('end', () => {
    let b = {}; try { b = JSON.parse(corps || '{}'); } catch { /* corps vide */ }
    const json = (code, o) => res.writeHead(code, { ...cors, 'Content-Type': 'application/json' }).end(JSON.stringify(o));
    if (url.pathname.startsWith('/rest/v1/rpc/')) journal.push({ rpc: url.pathname.split('/').pop(), corps: b, brut: corps, autorisation: req.headers.authorization });
    if (url.pathname === '/functions/v1/rappels-push') { serveur.test.appels.push({ corps: b, autorisation: req.headers.authorization }); return json(serveur.test.statut, serveur.test.statut === 200 ? { envoyes: 1, echecs: 0 } : { erreur: 'x' }); }
    if (url.pathname === '/auth/v1/otp') return json(200, {});
    if (url.pathname === '/auth/v1/verify') return b.token === '123456' ? json(200, session(b.email)) : json(403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
    if (url.pathname === '/auth/v1/token') return json(200, session('ok@exemple.fr'));
    if (url.pathname === '/auth/v1/user') return json(200, session('ok@exemple.fr').user);
    if (url.pathname === '/auth/v1/logout') { res.writeHead(204, cors).end(); return; }
    if (url.pathname === '/rest/v1/profils') return json(200, [{ plan: 'gratuit', cree_le: '2026-11-23T10:00:00Z' }]);
    if (url.pathname === '/rest/v1/liste_attente_premium') return json(200, []);
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const nom = url.pathname.split('/').pop();
      if (serveur.rpcEnPanne && nom === 'desactiver_notifications') return json(500, { code: 'XX000', message: 'panne simulée' });
      if (nom === 'activer_notifications' && !reSql.test(b.p_endpoint ?? '')) return json(400, { code: 'P0001', message: 'endpoint_invalide' });
      if (nom === 'activer_notifications') { serveur.actif = true; res.writeHead(204, cors).end(); return; }
      if (nom === 'remplacer_rappels_notif' && serveur.rappelsEnPanne) return json(400, { code: 'P0001', message: 'notifications_inactives' });
      if (nom === 'remplacer_rappels_notif') { serveur.rappels = b.p_rappels; return json(200, b.p_rappels.length); }
      if (nom === 'desactiver_notifications') { serveur.actif = false; serveur.rappels = null; res.writeHead(204, cors).end(); return; }
      res.writeHead(204, cors).end(); return;
    }
    json(404, { msg: 'inconnu' });
  });
});
await new Promise((ok) => faux.listen(0, '127.0.0.1', ok));
const URL_FAUX = `http://127.0.0.1:${faux.address().port}`;
const CLE = 'sb_publishable_cle_de_test_0123456789';
const VAPID_TEST = 'BA'.padEnd(87, 'A');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };
let vapid = '';
const site = http.createServer((req, res) => {
  let chemin = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (chemin === '/') chemin = '/index.html';
  const sansCache = { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' };
  if (chemin === '/js/supabase-config.js') { res.writeHead(200, sansCache).end(`export const SUPABASE = ${JSON.stringify({ url: URL_FAUX, cle: CLE })};`); return; }
  if (chemin === '/js/notifications-config.js') { res.writeHead(200, sansCache).end(`export const VAPID_PUBLIQUE = ${JSON.stringify(vapid)};`); return; }
  const f = path.join(RACINE, chemin);
  if (!f.startsWith(RACINE) || f.startsWith(path.join(RACINE, 'tests')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404).end('introuvable'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] ?? 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${site.address().port}`;

// Faux Web Push : permission et abonnement gardés dans le localStorage de la page (survivent au rechargement). Jamais de vrai service de notification.
await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
  try {
    const lire = () => JSON.parse(localStorage.getItem('__testpush') || '{"permission":"default","reponse":"granted","endpoint":null,"demandes":0}');
    const ecrire = (o) => localStorage.setItem('__testpush', JSON.stringify(o));
    if (window.Notification) {
      Object.defineProperty(Notification, 'permission', { get: () => lire().permission, configurable: true });
      Notification.requestPermission = async () => { const e = lire(); e.demandes++; if (e.permission === 'default') e.permission = e.reponse; ecrire(e); return e.permission; };
    }
    const faire = (endpoint) => ({ endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'P256DH_TEST', auth: 'AUTH_TEST' } }), unsubscribe: async () => { const e = lire(); e.endpoint = null; ecrire(e); return true; } });
    if (window.PushManager) {
      PushManager.prototype.getSubscription = async function () { const e = lire(); return e.endpoint ? faire(e.endpoint) : null; };
      PushManager.prototype.subscribe = async function (o) { const e = lire(); e.endpoint = e.endpointFourni || 'https://fcm.googleapis.com/fcm/send/abonnement-123'; e.longueurCle = o.applicationServerKey.length; ecrire(e); return faire(e.endpoint); };
    }
    if (localStorage.getItem('__testinstallee')) Object.defineProperty(navigator, 'standalone', { get: () => true, configurable: true });
  } catch (e) { /* page sans stockage */ }
})()` });
await send('Network.enable');
const recharger = async (hash = '#/animaux/rappels') => { await send('Page.navigate', { url: 'about:blank' }); await dort(200); await send('Page.navigate', { url: `${BASE}/index.html${hash}` }); await dort(2200); };
const push = () => ev(`JSON.parse(localStorage.getItem('__testpush') || 'null')`);
const reglerPush = (o) => ev(`localStorage.setItem('__testpush', JSON.stringify({ permission: 'default', reponse: 'granted', endpoint: null, demandes: 0, ...${JSON.stringify(o)} }))`);
const etatNotif = () => ev(`JSON.parse(localStorage.getItem('carnetpatte.notif') || 'null')`);
const appels = (nom) => journal.filter((j) => j.rpc === nom);
const saisir = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const soumettre = async (sel = 'form') => { await ev(`document.querySelector(${JSON.stringify(sel)}).requestSubmit()`); await dort(900); };
const carte = () => ev(`!!document.querySelector('[data-notifications] .nt-carte')`);
const bouton = (attr) => ev(`!!document.querySelector('[data-notif-${attr}]')`);
const clic = async (sel, attente = 1500) => { await ev(`document.querySelector(${JSON.stringify(sel)}).click()`); await dort(attente); };

const fichier = { version: 1, exemplesAjoutes: true, exporteLe: '2026-01-01T00:00:00.000Z',
  animaux: [{ id: 'a1', nom: 'Moka', espece: 'chien', especeAutre: '', race: 'Berger-secret-42', naissance: '2023-08-01', photo: '' }, { id: 'a2', nom: 'Mimi', espece: 'chat', especeAutre: '', race: '', naissance: '2022-01-01', photo: '' }],
  soins: [
    { id: 's-futur', animalId: 'a1', type: 'vaccin', titre: 'CHPPiL', date: jour(-300), notes: 'NOTE-PRIVEE-UNIQUE', rappel: jour(10), rappelFait: false },
    { id: 's-auj', animalId: 'a2', type: 'vermifuge', titre: '', date: jour(-90), notes: '', rappel: jour(0), rappelFait: false },
    { id: 's-passe', animalId: 'a1', type: 'vermifuge', titre: '', date: jour(-100), notes: '', rappel: jour(-5), rappelFait: false },
    { id: 's-fait', animalId: 'a1', type: 'vaccin', titre: 'Rage', date: jour(-200), notes: '', rappel: jour(20), rappelFait: true },
    { id: 's-orphelin', animalId: 'disparu', type: 'vaccin', titre: 'X', date: jour(-10), notes: '', rappel: jour(5), rappelFait: false },
  ], pesees: [{ id: 'p1', animalId: 'a1', date: jour(-3), poids: 31.4, notes: 'POIDS-PRIVE-UNIQUE' }] };

// ===== D. Sans clé publique : invisible =====
log('--- D. Sans clé publique ---');
vapid = '';
await send('Page.navigate', { url: `${BASE}/index.html` }); await dort(1800);
await taille(375, 812);
await ev(`import('/js/storage.js').then((m) => m.importer(${JSON.stringify(JSON.stringify(fichier))}))`);
await recharger('#/animaux/rappels');
verifier(!(await ev(`!!document.querySelector('[data-notifications]')`)), 'clé publique vide : aucun réglage de notifications dans Rappels');
await aller('#/profil');
verifier(!(await ev(`!!document.querySelector('[data-notifications]')`)), '… ni dans Profil');
verifier((await push()) === null || (await push()).demandes === 0, 'et jamais de demande de permission');

// ===== E. Clé renseignée, pas connecté =====
log('--- E. Pas connecté ---');
vapid = VAPID_TEST;
await recharger('#/animaux/rappels');
verifier(!(await carte()), 'Rappels, non connecté : aucune carte de notifications');
await aller('#/profil'); await dort(500);
verifier(await carte() && (await texte('[data-notifications]')).includes('compte gratuit') && await ev(`!!document.querySelector('[data-notifications] a[href="#/compte"]')`), 'Profil, non connecté : invitation à créer un compte gratuit');
verifier(!(await bouton('activer')), 'et pas de bouton « Activer »');
verifier((await push())?.demandes ?? 0 === 0, 'aucune permission demandée au chargement');
verifier(journal.length === 0, 'aucune requête vers le serveur sans compte');

// ===== F. Connexion, puis Rappels : bouton « Activer », rien n'est demandé tout seul =====
log('--- F. Connecté : proposition d’activer ---');
await aller('#/compte'); await dort(600);
await saisir('#cm-email', 'ok@exemple.fr'); await soumettre();
await saisir('#cm-code', '123456'); await soumettre(); await dort(800);
await recharger('#/animaux/rappels');
verifier(await carte() && await bouton('activer'), 'Rappels, connecté : carte avec « Activer les notifications »');
verifier((await ev(`document.querySelector('#nt-heure').value`)) === '9', 'heure proposée : 9 h par défaut');
verifier(((await push())?.demandes ?? 0) === 0 && journal.filter((j) => /notif/.test(j.rpc)).length === 0, 'rien n’a été demandé au navigateur ni envoyé au serveur au chargement');
await ecran('F-rappels-375');
await controler('Rappels avec la carte de notifications 375 px');
await axe('#contenu', 'Rappels + notifications');
await aller('#/profil'); await dort(600);
verifier(await carte() && await bouton('activer'), 'Profil, connecté : la même carte');
await ecran('F-profil-375');
await controler('Profil avec la carte de notifications 375 px');
await axe('#contenu', 'Profil + notifications');

// ===== G. Activation =====
log('--- G. Activation ---');
await aller('#/animaux/rappels'); await dort(600);
await clic('[data-notif-activer]', 2500);
const p1 = await push();
verifier(p1?.demandes === 1 && p1.permission === 'granted' && p1.endpoint === 'https://fcm.googleapis.com/fcm/send/abonnement-123' && p1.longueurCle === 65, 'la permission est demandée UNE fois, au clic ; abonnement créé avec la clé publique (65 octets)');
const act = appels('activer_notifications')[0]?.corps;
verifier(act?.p_heure === 9 && typeof act.p_fuseau === 'string' && act.p_fuseau.length > 2 && act.p_endpoint === 'https://fcm.googleapis.com/fcm/send/abonnement-123' && act.p_p256dh === 'P256DH_TEST' && act.p_auth === 'AUTH_TEST', 'le serveur reçoit : heure 9, fuseau, adresse d’envoi de l’appareil');
verifier(/^Bearer /.test(appels('activer_notifications')[0]?.autorisation ?? ''), 'l’appel est fait avec le jeton du compte connecté');
const liste = serveur.rappels ?? [];
verifier(liste.length === 2 && liste.map((x) => x.soin_id).sort().join() === 's-auj,s-futur', 'seuls les rappels à venir, non faits, d’un animal existant sont envoyés (pas le passé, pas le fait, pas l’orphelin)');
verifier(liste.every((x) => Object.keys(x).sort().join() === 'animal,date,soin_id,titre'), 'chaque rappel : date, titre, nom de l’animal (et son identifiant), rien d’autre');
verifier(liste.find((x) => x.soin_id === 's-futur')?.animal === 'Moka' && /Vaccin/.test(liste.find((x) => x.soin_id === 's-futur')?.titre ?? ''), 'titre et nom de l’animal corrects');
const tout = journal.map((j) => j.brut).join(' ');
verifier(!/NOTE-PRIVEE-UNIQUE|POIDS-PRIVE-UNIQUE|Berger-secret-42|2023-08-01|31\.4/.test(tout), 'ni notes, ni poids, ni race, ni date de naissance : rien de tout cela ne part');
verifier((await etatNotif())?.actif === true && (await etatNotif())?.heure === 9, 'état gardé sur l’appareil');
verifier(await ev(`document.querySelector('[data-notifications]').innerText.includes('Activées sur cet appareil')`) && await bouton('desactiver') && !(await bouton('activer')), 'la carte passe à « Activées » avec « Désactiver »');
await ecran('G-active-375');
await controler('carte « Activées » 375 px');
await axe('#contenu', 'notifications activées');

// ===== H. Heure, mise à jour des rappels =====
log('--- H. Heure et mise à jour ---');
await ev(`(() => { const s = document.querySelector('#nt-heure'); s.value = '14'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`); await dort(1000);
verifier(appels('regler_notifications').at(-1)?.corps?.p_heure === 14 && (await etatNotif())?.heure === 14, 'changer l’heure : 14 h envoyée au serveur et gardée');
const avant = appels('remplacer_rappels_notif').length;
await ev(`import('/js/storage.js').then((m) => m.ajouter('soins', { animalId: 'a2', type: 'vaccin', titre: 'Typhus', date: '${jour(0)}', notes: '', rappel: '${jour(30)}', rappelFait: false }))`); await dort(3200);
verifier(appels('remplacer_rappels_notif').length === avant + 1 && serveur.rappels.length === 3, 'un soin avec rappel ajouté : la liste du serveur passe à 3 (une seule mise à jour)');
await ev(`import('/js/storage.js').then((m) => m.modifier('soins', 's-auj', { rappelFait: true }))`); await dort(3200);
verifier(serveur.rappels.length === 2 && !serveur.rappels.some((x) => x.soin_id === 's-auj'), 'rappel marqué « fait » : il disparaît de la liste du serveur');
const avantRecharge = appels('remplacer_rappels_notif').length;
await recharger('#/profil');
verifier(await ev(`document.querySelector('[data-notifications]').innerText.includes('Activées sur cet appareil')`) && (await ev(`document.querySelector('#nt-heure').value`)) === '14', 'après rechargement (Profil) : toujours activées, heure 14 h');
verifier(appels('remplacer_rappels_notif').length === avantRecharge, 'rien n’a changé : aucun renvoi inutile au serveur');

// ===== H2. Notification de test et erreur de synchronisation visible =====
log('--- H2. Test et erreur visible ---');
verifier(await bouton('test'), 'la carte « Activées » propose « Envoyer une notification de test »');
const avantTest = appels('remplacer_rappels_notif').length;
await clic('[data-notif-test]', 1800);
verifier(serveur.test.appels.length === 1 && serveur.test.appels[0].corps?.test === true && /^Bearer /.test(serveur.test.appels[0].autorisation ?? ''), 'le test appelle la fonction du serveur avec le jeton du compte et { test: true }');
verifier(appels('remplacer_rappels_notif').length === avantTest + 1, 'le test envoie d’abord la liste des rappels');
serveur.test.statut = 429;
await clic('[data-notif-test]', 1500);
verifier(await ev(`document.body.innerText.includes('plusieurs tests')`), 'trop d’essais (429) : message clair');
serveur.test.statut = 200;
serveur.rappelsEnPanne = true;
await ev(`import('/js/storage.js').then((m) => m.ajouter('soins', { animalId: 'a2', type: 'vaccin', titre: 'Rage', date: '${jour(0)}', notes: '', rappel: '${jour(40)}', rappelFait: false }))`); await dort(3200);
verifier(/notifications_inactives/.test((await etatNotif())?.erreurSynchro ?? ''), 'une synchro refusée par le serveur est GARDÉE (plus d’échec silencieux)');
await recharger('#/animaux/rappels');
verifier(await ev(`document.querySelector('[data-notifications]').innerText.includes('pas pu être envoyés')`), 'la carte affiche l’erreur de synchro');
serveur.rappelsEnPanne = false;
await recharger('#/animaux/rappels'); await dort(1500);
verifier(!(await etatNotif())?.erreurSynchro && serveur.rappels.length === 3, 'serveur rétabli : la liste est renvoyée au lancement et l’erreur disparaît');

// ===== I. Désactivation =====
log('--- I. Désactivation ---');
await clic('[data-notif-desactiver]', 2000);
verifier(appels('desactiver_notifications').length === 1 && serveur.actif === false && serveur.rappels === null, 'le serveur est vidé (réglages, appareils, rappels)');
verifier((await push())?.endpoint === null && (await etatNotif()) === null, 'l’appareil est désabonné et l’état local effacé');
verifier(await bouton('activer') && !(await bouton('desactiver')), 'la carte propose à nouveau « Activer »');
// Serveur injoignable à la désactivation : l'appareil se tait quand même, la suppression est retentée au lancement suivant
await clic('[data-notif-activer]', 2500);
serveur.rpcEnPanne = true;
await clic('[data-notif-desactiver]', 1800);
verifier((await push())?.endpoint === null && (await etatNotif())?.aSupprimer === true && serveur.actif === true, 'serveur en panne : l’appareil est déjà désabonné, la suppression reste à faire');
serveur.rpcEnPanne = false;
await recharger('#/accueil');
verifier(serveur.actif === false && (await etatNotif()) === null, 'au lancement suivant : la suppression est terminée sur le serveur, l’état local effacé');

// ===== J. Permission refusée, iPhone =====
log('--- J. Permission refusée et iPhone ---');
await reglerPush({ reponse: 'denied' });
await recharger('#/animaux/rappels');
const avantRefus = appels('activer_notifications').length;
await clic('[data-notif-activer]', 1500);
verifier((await push())?.permission === 'denied' && appels('activer_notifications').length === avantRefus, 'permission refusée au clic : rien n’est envoyé au serveur');
verifier(await ev(`!!document.querySelector('.cp-notif--erreur')`), 'un message d’erreur clair est affiché');
await recharger('#/animaux/rappels');
verifier((await texte('[data-notifications]')).includes('bloquées') && !(await bouton('activer')), 'permission bloquée : explication, pas de bouton inutile');
await reglerPush({});
await reglerPush({ endpointFourni: 'https://pirate.example.com/web.push.apple.com/x' });
await recharger('#/animaux/rappels');
const avantPirate = appels('activer_notifications').length;
await clic('[data-notif-activer]', 2000);
verifier(appels('activer_notifications').length === avantPirate + 1 && serveur.actif === false && (await etatNotif()) === null && (await push())?.endpoint === null, 'endpoint inconnu : refusé par le serveur, l’appareil est désabonné, rien n’est gardé');
verifier((await ev(`document.querySelector('.cp-notif--erreur')?.innerText ?? ''`)).includes('service de notification'), 'et un message clair l’explique');
await reglerPush({});
await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1', platform: 'iPhone' });
await recharger('#/animaux/rappels');
const guide = await texte('[data-notifications]');
verifier(/écran d'accueil/.test(guide) && /iOS 16\.4/.test(guide) && /Partager/.test(guide) && await ev(`document.querySelectorAll('.nt-guide__etapes li').length === 4`), 'iPhone, appli non installée : guide en 4 étapes (Partager, écran d’accueil, iOS 16.4)');
verifier(!(await bouton('activer')) && ((await push())?.demandes ?? 0) === 0, 'et pas de bouton « Activer » ni de demande de permission');
await ecran('J-iphone-guide-375');
await controler('guide iPhone 375 px');
await axe('#contenu', 'guide iPhone');
await ev(`localStorage.setItem('__testinstallee', '1')`);
await recharger('#/animaux/rappels');
verifier(await bouton('activer') && !(await ev(`!!document.querySelector('.nt-guide')`)), 'iPhone, appli installée : le bouton « Activer » apparaît, plus de guide');
await send('Emulation.setUserAgentOverride', { userAgent: '' });
await ev(`localStorage.removeItem('__testinstallee')`);

// ===== K. Déconnexion et suppression du compte =====
log('--- K. Déconnexion et suppression du compte ---');
await recharger('#/animaux/rappels');
await clic('[data-notif-activer]', 2500);
verifier(serveur.actif === true && (await etatNotif())?.actif === true, 'réactivées pour le test de déconnexion');
await ev(`import('/js/compte.js').then((m) => m.deconnecter())`); await dort(1200);
const retrait = appels('retirer_appareil').at(-1);
verifier(retrait?.corps?.p_endpoint === 'https://fcm.googleapis.com/fcm/send/abonnement-123' && (await etatNotif()) === null && (await push())?.endpoint === null, 'déconnexion : l’appareil est retiré du serveur, désabonné, état local effacé');
await ev(`localStorage.setItem('carnetpatte.notif', JSON.stringify({ actif: true, heure: 9, endpoint: 'https://push.exemple.test/x' }))`);
await ev(`import('/js/notifications.js').then((m) => m.oublierApresSuppressionCompte())`); await dort(400);
verifier((await etatNotif()) === null, 'compte supprimé : l’état local des notifications est oublié (le serveur efface tout en cascade)');

// ===== L. Confidentialité =====
log('--- L. Confidentialité ---');
await aller('#/confidentialite'); await dort(500);
const confid = await texte('#contenu');
verifier(/Notifications de rappels/.test(confid) && /date/.test(confid) && /titre/.test(confid) && /nom de l'animal/.test(confid), 'la page Confidentialité décrit les notifications : date, titre, nom de l’animal');
verifier(/Désactiver les notifications|désactivant|Désactiver/i.test(confid) && /effac/.test(confid) && /7 jours/.test(confid), 'elle dit comment les effacer et pendant combien de temps');
verifier(/Apple, Google, Microsoft ou Mozilla/.test(confid) && /décembre 2026/.test(confid), 'elle nomme les services de notification et porte la date de mise à jour');
await controler('Confidentialité 375 px');
verifier(erreurs.length === 0, `aucune erreur de console (${erreurs.length})`);

faux.close(); site.close(); faux.closeAllConnections(); site.closeAllConnections();
fin(true);
