// Écran de bienvenue (1ʳᵉ visite seulement) et petit bandeau de rappel sur l'Accueil.
// L'appli reste 100 % utilisable sans compte : rien ici n'est obligatoire, et rien n'est affiché si les comptes ne sont pas configurés
// (js/supabase-config.js vide) ou si on est déjà connecté. Seul un petit repère est gardé sur l'appareil (clé ci-dessous), jamais envoyé nulle part.

import { icone } from '../../js/icons.js';
import { bouton } from '../../js/composants.js';
import { estConfigure } from '../../js/compte.js';
import * as storage from '../../js/storage.js';

const CLE = 'carnetpatte.bienvenue'; // { vu: true, rappelLe: <ms> } : écran déjà montré · dernier bandeau montré
const CLE_SESSION = 'carnetpatte.compte'; // la session Supabase (js/compte.js) : présente = on est connecté
const SEMAINE = 7 * 24 * 3600 * 1000;
const ANIMAUX_POUR_RAPPEL = 3; // le bandeau n'apparaît qu'à partir de 3 animaux ajoutés (les exemples ne comptent pas)

const lire = () => { try { return JSON.parse(localStorage.getItem(CLE)) ?? {}; } catch { return {}; } };
const ecrire = (changements) => { try { localStorage.setItem(CLE, JSON.stringify({ ...lire(), ...changements })); } catch { /* stockage bloqué : tant pis */ } };
const estConnecte = () => { try { return Boolean(localStorage.getItem(CLE_SESSION)); } catch { return false; } };

const AVANTAGES = [
  { icone: 'smartphone', texte: 'Vos animaux restent sur votre téléphone' },
  { icone: 'bell', texte: 'Rappels de soins, même appli fermée' },
  { icone: 'shield-check', texte: 'Compte gratuit, sans mot de passe' },
];

/** Montre l'écran de bienvenue si c'est la toute première visite. `premiereVisite` : aucun carnet n'existait avant ce lancement. */
export function demarrerBienvenue({ premiereVisite }) {
  if (!premiereVisite || !estConfigure() || estConnecte() || lire().vu) return null;
  ecrire({ vu: true, rappelLe: Date.now() }); // vu dès l'affichage : quelle que soit la façon de le fermer, il ne revient pas
  return ouvrirBienvenue();
}

function ouvrirBienvenue() {
  const dlg = document.createElement('dialog');
  dlg.className = 'cp-bienvenue';
  dlg.setAttribute('aria-labelledby', 'bv-titre');
  dlg.innerHTML = `
    <div class="bv__contenu">
      <span class="bv__logo" aria-hidden="true">${icone('paw-print', { taille: 40 })}</span>
      <h1 class="bv__titre" id="bv-titre">Bienvenue sur Carnet Patte</h1>
      <p class="bv__intro">Le carnet de santé de vos compagnons, simple et privé.</p>
      <ul class="bv__avantages">
        ${AVANTAGES.map((a) => `<li class="bv__avantage"><span class="bv__avantage-icone" aria-hidden="true">${icone(a.icone, { taille: 22 })}</span><span>${a.texte}</span></li>`).join('')}
      </ul>
      <div class="bv__actions">
        ${bouton({ texte: 'Créer mon compte', icone: 'user', attrs: { 'data-creer': true } })}
        ${bouton({ texte: 'Continuer sans compte', variante: 'secondaire', attrs: { 'data-continuer': true } })}
      </div>
      <p class="bv__note">Sans compte, rien ne quitte votre appareil. <a href="#/confidentialite" data-confidentialite>Confidentialité</a></p>
    </div>`;
  document.body.append(dlg);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.querySelector('[data-continuer]').addEventListener('click', () => dlg.close());
  dlg.querySelector('[data-creer]').addEventListener('click', () => { dlg.close(); location.hash = '#/compte'; });
  dlg.querySelector('[data-confidentialite]').addEventListener('click', () => dlg.close()); // la page s'ouvre ; on ne remontre pas l'écran
  dlg.showModal();
  dlg.querySelector('[data-creer]').focus();
  return dlg;
}

// ----- Bandeau de rappel sur l'Accueil -----
let bandeauMontre = false; // décidé une fois par visite : il reste affiché tant qu'on reste sur l'Accueil, sans consommer une 2ᵉ semaine
let bandeauFerme = false;

/** HTML du bandeau (ou '' s'il ne doit pas s'afficher). Au plus un affichage par semaine, seulement sans compte, à partir de 3 animaux. */
export function bandeauCompteHtml() {
  if (bandeauFerme || !estConfigure() || estConnecte()) return '';
  if (!bandeauMontre) {
    const reels = storage.lister('animaux').filter((a) => !a.exemple).length;
    const etat = lire();
    if (reels < ANIMAUX_POUR_RAPPEL || Date.now() - (etat.rappelLe ?? 0) < SEMAINE) return '';
    ecrire({ rappelLe: Date.now() });
    bandeauMontre = true;
  }
  return `
    <aside class="bv-bandeau cp-carte" aria-label="Créer un compte">
      <span class="bv-bandeau__icone" aria-hidden="true">${icone('bell', { taille: 22 })}</span>
      <p class="bv-bandeau__texte"><strong>Un compte gratuit</strong> pour recevoir vos rappels en notification. <a href="#/compte">Créer mon compte</a></p>
      ${bouton({ variante: 'discret', taille: 's', seul: true, icone: 'x', titre: 'Masquer', attrs: { 'data-bandeau-fermer': true } })}
    </aside>`;
}

/** Branche la croix du bandeau (appelée après l'affichage de l'Accueil). */
export function brancherBandeau(zone) {
  zone.querySelector('[data-bandeau-fermer]')?.addEventListener('click', () => { bandeauFerme = true; zone.querySelector('.bv-bandeau')?.remove(); });
}
