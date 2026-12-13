// Réglages des notifications de rappels : une carte réutilisée dans « Rappels » et « Profil ».
// Rien n'est demandé au navigateur ici au chargement : la permission n'est demandée qu'au clic sur « Activer les notifications ».
// Visible seulement si les comptes sont configurés ET la clé publique des notifications renseignée (js/notifications-config.js).

import { icone } from '../../js/icons.js';
import { echapper } from '../../js/utils.js';
import { bouton, selecteur, notifier } from '../../js/composants.js';
import { messageErreur, utilisateur } from '../../js/compte.js';
import * as notif from '../../js/notifications.js';

const HEURES = Array.from({ length: 24 }, (_, h) => ({ valeur: String(h), texte: `${h} h` }));

/** Emplacement de la carte, à placer dans la page ; `monter` le remplit ensuite. */
export const emplacementNotifications = (contexte) => (notif.disponible() ? `<div class="nt-emplacement" data-notifications="${contexte}"></div>` : '');

const GUIDE_IPHONE = `
  <details class="nt-guide" open>
    <summary>Comment installer l'appli sur l'iPhone (iOS 16.4 ou plus)</summary>
    <ol class="nt-guide__etapes">
      <li>Ouvrez Carnet Patte dans <strong>Safari</strong>.</li>
      <li>Touchez le bouton <strong>Partager</strong> (le carré avec une flèche vers le haut), en bas de l'écran.</li>
      <li>Choisissez <strong>« Sur l'écran d'accueil »</strong>, puis <strong>Ajouter</strong>.</li>
      <li>Ouvrez Carnet Patte <strong>depuis son icône</strong> sur l'écran d'accueil, revenez ici et touchez « Activer les notifications ».</li>
    </ol>
  </details>`;

const coque = (corps, titre = 'Notifications de rappels') => `
  <section class="cp-carte nt-carte" aria-labelledby="nt-titre">
    <div class="nt-carte__tete"><span class="nt-carte__icone" aria-hidden="true">${icone('bell', { taille: 22 })}</span><h2 id="nt-titre">${echapper(titre)}</h2></div>
    ${corps}
  </section>`;

/** Remplit l'emplacement (appelée après l'affichage de la page). `contexte` : 'rappels' (rien si non connecté) ou 'profil' (invite à créer un compte). */
export async function monter(zone) {
  const place = zone.querySelector('[data-notifications]');
  if (!place) return;
  const contexte = place.dataset.notifications;
  if (!notif.disponible()) return;
  const connecte = Boolean(await utilisateur().catch(() => null));
  if (!place.isConnected) return; // la page a changé pendant ce temps
  if (!connecte) {
    place.innerHTML = contexte === 'profil'
      ? coque('<p class="cp-doux">Recevez une notification le jour de chaque rappel, même appli fermée : il suffit d\'un compte gratuit. <a href="#/compte">Créer mon compte</a>.</p>')
      : '';
    return;
  }
  const rendu = async () => {
    const sit = notif.situation();
    const active = await notif.sontActives();
    const heure = String(notif.etatLocal().heure ?? notif.HEURE_PAR_DEFAUT);
    const erreurSynchro = notif.etatLocal().erreurSynchro;
    if (!place.isConnected) return;
    let corps;
    if (sit === 'ios-installer') {
      corps = `<p>Sur iPhone et iPad, les notifications ne fonctionnent que si Carnet Patte est installée sur l'écran d'accueil.</p>${GUIDE_IPHONE}`;
    } else if (sit === 'ios-ancien' || sit === 'non-supporte') {
      corps = `<p class="cp-doux">${sit === 'ios-ancien' ? 'Les notifications demandent iOS 16.4 ou plus récent. Mettez votre iPhone à jour pour les activer.' : 'Ce navigateur ne permet pas les notifications. Essayez avec Chrome, Edge, Firefox ou Safari récent.'} Vos rappels restent visibles dans l'appli.</p>`;
    } else if (sit === 'refuse' && !active) {
      corps = '<p class="cp-doux">Les notifications sont bloquées pour Carnet Patte dans les réglages de votre appareil ou de votre navigateur. Autorisez-les, puis revenez ici pour les activer.</p>';
    } else if (active) {
      corps = `
        <p class="nt-etat" role="status">${icone('circle-check', { taille: 18 })}<span>Activées sur cet appareil : vous recevrez une notification le jour de chaque rappel.</span></p>
        <div class="nt-reglage">${selecteur({ id: 'nt-heure', label: 'Heure de la notification', options: HEURES, valeur: heure })}</div>
        ${erreurSynchro ? `<p class="cp-doux" role="alert">Vos rappels n'ont pas pu être envoyés au serveur : <code>${echapper(erreurSynchro)}</code></p>` : ''}
        <div class="nt-actions">${bouton({ texte: 'Envoyer une notification de test', icone: 'bell', variante: 'secondaire', taille: 's', attrs: { 'data-notif-test': true } })}
          ${bouton({ texte: 'Désactiver les notifications', variante: 'secondaire', taille: 's', attrs: { 'data-notif-desactiver': true } })}</div>
        <p class="cp-doux">Désactiver efface aussitôt de nos serveurs vos réglages et les rappels envoyés pour les notifications. Supprimer votre compte les efface aussi. <a href="#/confidentialite">Confidentialité</a></p>`;
    } else {
      corps = `
        <p>Recevez une notification le jour de chaque rappel, même appli fermée. Il faut pour cela envoyer à nos serveurs la date, le titre du rappel et le nom de l'animal, rien d'autre.</p>
        <div class="nt-reglage">${selecteur({ id: 'nt-heure', label: 'Heure de la notification', options: HEURES, valeur: heure })}</div>
        <div class="nt-actions">${bouton({ texte: 'Activer les notifications', icone: 'bell', attrs: { 'data-notif-activer': true } })}</div>
        <p class="cp-doux">Gratuit. Vous pouvez les désactiver à tout moment. <a href="#/confidentialite">Confidentialité</a></p>`;
    }
    place.innerHTML = coque(corps);
  };
  await rendu();

  place.addEventListener('click', async (e) => {
    const activer = e.target.closest('[data-notif-activer]');
    const desactiver = e.target.closest('[data-notif-desactiver]');
    const test = e.target.closest('[data-notif-test]');
    const bouton_ = activer ?? desactiver ?? test;
    if (!bouton_ || bouton_.getAttribute('aria-busy') === 'true') return;
    bouton_.setAttribute('aria-busy', 'true');
    try {
      if (activer) {
        await notif.activer(place.querySelector('#nt-heure')?.value ?? notif.HEURE_PAR_DEFAUT);
        notifier('Notifications activées');
      } else if (test) {
        const r = await notif.envoyerTest();
        notifier(`Notification de test envoyée (${r.rappels} rappel${r.rappels > 1 ? 's' : ''} à venir synchronisé${r.rappels > 1 ? 's' : ''})`);
        if (r.erreurSynchro) notifier(texteErreur(r.erreurSynchro), { type: 'erreur' });
      } else {
        await notif.desactiver();
        notifier('Notifications désactivées, données effacées');
      }
    } catch (err) {
      notifier(texteErreur(err), { type: 'erreur' });
    } finally { await rendu(); }
  });
  place.addEventListener('change', async (e) => {
    if (e.target.id !== 'nt-heure') return;
    try { await notif.changerHeure(e.target.value); notifier(`Notification à ${e.target.value} h`); } catch (err) { notifier(texteErreur(err), { type: 'erreur' }); await rendu(); }
  });
}

function texteErreur(e) {
  const t = String(e?.message ?? '');
  if (/permission_refusee/.test(t)) return 'Notifications refusées : autorisez-les dans les réglages de votre appareil, puis réessayez.';
  if (/non_pret/.test(t)) return "Cet appareil ne peut pas encore recevoir de notifications (voir les explications ci-dessus).";
  if (/endpoint_invalide/.test(t)) return "Ce navigateur n'utilise pas un service de notification pris en charge : les notifications ne peuvent pas y être activées.";
  if (/trop_de_tests/.test(t)) return 'Déjà plusieurs tests cette heure : réessayez un peu plus tard.';
  if (/aucun_appareil/.test(t)) return "Aucun appareil enregistré pour ce compte : désactivez puis réactivez les notifications.";
  if (/envoi_refuse/.test(t)) return "Le service de notification de l'appareil a refusé l'envoi. Désactivez puis réactivez les notifications.";
  if (/non connecté/.test(t)) return 'Connectez-vous à votre compte pour activer les notifications.';
  return messageErreur(e);
}
