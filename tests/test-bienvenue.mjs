// Test « bienvenue » : écran de la 1ʳᵉ visite et bandeau de rappel « Créer un compte » (modules/accueil/bienvenue.js).
// Aucun serveur Supabase n'est appelé : le site du test sert une config « remplie » (adresse locale fictive), seule chose dont l'écran a besoin.
// Vérifie : affiché à la 1ʳᵉ visite seulement · pas si connecté, pas si les comptes ne sont pas configurés, pas pour un carnet existant ·
// « Créer mon compte » (principal) ouvre la connexion, « Continuer sans compte » ferme et ne revient pas · lien Confidentialité · appli utilisable sans compte ·
// bandeau : à partir de 3 animaux (exemples exclus), au plus une fois par semaine, fermable, jamais si connecté · aucune requête réseau · écrans 375 et 1280 px · accessibilité.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ouvrirEdge, dort, jour } from './outil-cdp.mjs';

const [S, , TAG] = process.argv.slice(2);
const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { send, ev, log, verifier, texte, ecran, aller, axe, fin, taille, controler } = await ouvrirEdge({ sortie: S, balise: TAG, port: +(process.env.PORT || 9360), avecBienvenue: true });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json' };
let configVide = false;
const demandes = [];
const site = http.createServer((req, res) => {
  let chemin = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (chemin === '/') chemin = '/index.html';
  if (chemin === '/js/supabase-config.js') { res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' }).end(`export const SUPABASE = ${JSON.stringify(configVide ? { url: '', cle: '' } : { url: 'http://127.0.0.1:9', cle: 'cle-publique-de-test-0123456789' })};`); return; }
  const f = path.join(RACINE, chemin);
  if (!f.startsWith(RACINE) || f.startsWith(path.join(RACINE, 'tests')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404).end('introuvable'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] ?? 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise((ok) => site.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${site.address().port}`;
const ouvert = () => ev(`!!document.querySelector('dialog.cp-bienvenue[open]')`);
const bandeau = () => ev(`!!document.querySelector('.bv-bandeau')`);
const repere = () => ev(`JSON.parse(localStorage.getItem('carnetpatte.bienvenue') ?? 'null')`);
// about:blank d'abord : naviguer de index.html vers index.html#/accueil ne rechargerait PAS la page (simple changement d'ancre)
const recharger = async (hash = '#/accueil') => { await send('Page.navigate', { url: 'about:blank' }); await dort(200); await send('Page.navigate', { url: `${BASE}/index.html${hash}` }); await dort(1800); };
const jours = (n) => Date.now() - n * 24 * 3600 * 1000;
const vierge = () => ev(`localStorage.clear()`); // comme une 1ʳᵉ visite : ni carnet, ni repère
const carnet = (animaux) => JSON.stringify({ version: 1, exemplesAjoutes: true, profil: { prenom: '' }, animaux, soins: [], pesees: [], oeufs: [], stocks: [], fichesGarde: {} });
const animaux = (n, exemple = false) => Array.from({ length: n }, (_, i) => ({ id: `a${i}${exemple ? 'e' : ''}`, nom: `Bête${i}`, espece: 'chien', especeAutre: '', race: '', naissance: '2023-01-01', photo: '', ...(exemple ? { exemple: true } : {}) }));
const poser = (cle, valeur) => ev(`localStorage.setItem(${JSON.stringify(cle)}, ${JSON.stringify(valeur)})`);

await send('Network.enable');
await send('Page.navigate', { url: `${BASE}/index.html` }); await dort(1500);
await taille(375, 812);

// ===== 1. Première visite : l'écran apparaît =====
log('--- 1. Première visite ---');
await vierge(); await recharger();
verifier(await ouvert(), 'première visite : l’écran de bienvenue est ouvert');
verifier((await texte('dialog.cp-bienvenue h1')) === 'Bienvenue sur Carnet Patte', 'titre « Bienvenue sur Carnet Patte »');
verifier(await ev(`document.querySelectorAll('.bv__avantage').length === 3`), '3 avantages courts');
verifier(await ev(`(() => { const b = [...document.querySelectorAll('dialog.cp-bienvenue .cp-btn')]; return b.length === 2 && b[0].innerText.trim() === 'Créer mon compte' && b[1].innerText.trim() === 'Continuer sans compte' && !b[0].className.includes('secondaire') && b[1].className.includes('secondaire'); })()`), '« Créer mon compte » est le bouton principal, « Continuer sans compte » le secondaire');
verifier(await ev(`document.querySelector('dialog.cp-bienvenue a[href="#/confidentialite"]')?.innerText.includes('Confidentialité')`), 'lien vers la Confidentialité');
verifier(await ev(`document.querySelector('.bv__logo svg') !== null`), 'logo présent');
verifier((await repere())?.vu === true, 'le repère « vu » est posé dès l’affichage');
await ecran('1-bienvenue-375');
await controler('écran de bienvenue 375 px', 'dialog.cp-bienvenue');
await axe('dialog.cp-bienvenue', 'écran de bienvenue 375 px');
await taille(1280, 800); await dort(300);
await controler('écran de bienvenue 1280 px', 'dialog.cp-bienvenue');
await ecran('1-bienvenue-1280');
await taille(375, 812);

// ===== 2. « Continuer sans compte » : ferme et ne revient pas ; l'appli reste utilisable =====
log('--- 2. Continuer sans compte ---');
await ev(`document.querySelector('[data-continuer]').click()`); await dort(400);
verifier(!(await ouvert()), '« Continuer sans compte » ferme l’écran');
await recharger();
verifier(!(await ouvert()), 'après rechargement : l’écran ne revient pas');
await aller('#/animaux'); await dort(500);
verifier((await texte('#contenu')).includes('Moka'), 'sans compte, l’appli est utilisable (liste des animaux)');
const ressources = await ev(`performance.getEntriesByType('resource').map((r) => r.name)`);
verifier(!ressources.some((n) => n.includes('127.0.0.1:9/') || n.includes('assets/supabase/')), 'aucune requête vers Supabase (ni bibliothèque) tant qu’on n’a pas choisi de créer un compte');

// ===== 3. « Créer mon compte » ouvre la connexion =====
log('--- 3. Créer mon compte ---');
await vierge(); await recharger();
verifier(await ouvert(), 'nouvelle 1ʳᵉ visite : écran ouvert');
await ev(`document.querySelector('[data-creer]').click()`); await dort(900);
verifier(!(await ouvert()) && (await ev('location.hash')) === '#/compte', '« Créer mon compte » ferme l’écran et ouvre #/compte');
verifier(await ev(`!!document.querySelector('#cm-email')`), 'la connexion par e-mail est affichée');
await vierge(); await recharger();
await ev(`document.querySelector('[data-confidentialite]').click()`); await dort(900);
verifier(!(await ouvert()) && (await ev('location.hash')) === '#/confidentialite', 'le lien Confidentialité ferme l’écran et ouvre la page');
await vierge(); await recharger();
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await dort(400);
verifier(!(await ouvert()), 'Échap ferme l’écran (comme « Continuer sans compte »)');

// ===== 4. Cas où l'écran n'apparaît pas =====
log('--- 4. Cas où il n’apparaît pas ---');
await vierge(); await poser('carnetpatte.compte', '{"access_token":"x"}'); await recharger();
verifier(!(await ouvert()), 'déjà connecté (session présente) : pas d’écran');
await vierge(); await poser('carnetpatte.v1', carnet(animaux(1))); await recharger();
verifier(!(await ouvert()), 'carnet existant (utilisateur actuel) : pas d’écran de bienvenue');
verifier((await repere()) === null, 'et aucun repère n’est posé pour lui (le bandeau reste possible)');
configVide = true; await vierge(); await recharger();
verifier(!(await ouvert()), 'comptes non configurés (js/supabase-config.js vide) : pas d’écran');
configVide = false;

// ===== 5. Bandeau de rappel =====
log('--- 5. Bandeau de rappel sur l’Accueil ---');
await vierge(); await poser('carnetpatte.v1', carnet(animaux(2))); await recharger();
verifier(!(await bandeau()), '2 animaux : pas de bandeau');
await vierge(); await poser('carnetpatte.v1', carnet(animaux(2).concat(animaux(5, true)))); await recharger();
verifier(!(await bandeau()), '2 animaux + 5 exemples : les exemples ne comptent pas, pas de bandeau');
await vierge(); await poser('carnetpatte.v1', carnet(animaux(3))); await recharger();
verifier(await bandeau(), '3 animaux, sans compte, jamais montré : le bandeau apparaît');
verifier(await ev(`document.querySelector('.bv-bandeau a[href="#/compte"]')?.innerText.includes('Créer mon compte')`), 'le bandeau propose « Créer mon compte »');
verifier(typeof (await repere())?.rappelLe === 'number', 'la date du dernier bandeau est enregistrée');
await ecran('5-bandeau-375');
await controler('Accueil avec bandeau 375 px');
await axe('#contenu', 'Accueil avec bandeau');
await aller('#/animaux'); await aller('#/accueil');
verifier(await bandeau(), 'en revenant sur l’Accueil pendant la même visite : toujours affiché');
await ev(`document.querySelector('[data-bandeau-fermer]').click()`); await dort(300);
verifier(!(await bandeau()), 'la croix masque le bandeau');
await aller('#/animaux'); await aller('#/accueil');
verifier(!(await bandeau()), 'masqué pour le reste de la visite');
await recharger();
verifier(!(await bandeau()), 'visite suivante, moins d’une semaine après : pas de bandeau (au plus un par semaine)');
await ev(`localStorage.setItem('carnetpatte.bienvenue', JSON.stringify({ vu: true, rappelLe: ${jours(6)} }))`); await recharger();
verifier(!(await bandeau()), 'il y a 6 jours : toujours pas');
await ev(`localStorage.setItem('carnetpatte.bienvenue', JSON.stringify({ vu: true, rappelLe: ${jours(8)} }))`); await recharger();
verifier(await bandeau(), 'il y a 8 jours : le bandeau revient');
await ev(`localStorage.setItem('carnetpatte.bienvenue', JSON.stringify({ vu: true, rappelLe: ${jours(8)} }))`); await poser('carnetpatte.compte', '{"access_token":"x"}'); await recharger();
verifier(!(await bandeau()), 'connecté : jamais de bandeau');
await ev(`localStorage.removeItem('carnetpatte.compte')`);
configVide = true; await ev(`localStorage.setItem('carnetpatte.bienvenue', JSON.stringify({ vu: true, rappelLe: ${jours(8)} }))`); await recharger();
verifier(!(await bandeau()), 'comptes non configurés : jamais de bandeau');
configVide = false;

// ===== 6. 1ʳᵉ visite : l'écran compte comme « bandeau montré » (pas de double sollicitation) =====
log('--- 6. Pas de double sollicitation ---');
await vierge(); await recharger();
await ev(`document.querySelector('[data-continuer]').click()`); await dort(300);
await ev(`import('/js/storage.js').then((m) => { for (let i = 0; i < 3; i++) m.ajouter('animaux', { nom: 'Nouveau' + i, espece: 'chat', especeAutre: '', race: '', naissance: '2024-01-01', photo: '' }); })`);
await recharger();
verifier(!(await bandeau()), '3 animaux ajoutés le jour de la 1ʳᵉ visite : pas de bandeau avant une semaine');

const exp = await ev(`import('/js/storage.js').then(m=>m.exporter())`);
site.close(); site.closeAllConnections();
fin(typeof exp === 'string' && exp.length > 10);
