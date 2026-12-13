# Notifications de rappels (Web Push) : mise en service

Les notifications arrivent **le jour du rappel, à l'heure choisie** (9 h par défaut), pour les comptes connectés (gratuit et Premium).
Tant que la clé publique de `js/notifications-config.js` est vide, **rien n'apparaît dans l'appli** : on peut donc publier le code avant d'avoir fait ces étapes.

Comment ça marche : l'appli envoie au serveur, **seulement si on active les notifications**, la date, le titre du rappel et le nom de l'animal (table `notif_rappels`).
Chaque heure, `pg_cron` appelle l'Edge Function `rappels-push`, qui envoie les notifications dues par Web Push.
Seules les adresses d'envoi des vrais services Web Push (Apple, Google, Mozilla, Microsoft) sont acceptées : par la base (erreur `endpoint_invalide`) et de nouveau par la fonction avant chaque envoi.
Détail de ce qui est stocké : `supabase/etape5.sql` et la page Confidentialité de l'appli.

## À faire une seule fois (dans cet ordre)

### 1. Créer les clés VAPID
Dans un terminal (n'importe quel dossier, pas le dépôt) :

```
npx web-push generate-vapid-keys
```

Vous obtenez une **clé publique** et une **clé privée**. La privée ne doit **jamais** être écrite dans le dépôt, ni dans un message, ni dans un fichier du projet : seulement dans les secrets Supabase (étape 3).
Dites-moi seulement la **clé publique** (elle est publique par conception) : je la mets dans `js/notifications-config.js`.

### 2. Activer deux extensions
Supabase → **Database → Extensions** : activer `pg_cron` et `pg_net` (les deux sont gratuites).

### 3. Mettre les secrets de la fonction
Choisissez un texte secret long et aléatoire pour `CRON_SECRET` (par exemple 40 caractères). Puis :

```
supabase secrets set --project-ref tiqtmoyxxqzabgaaiwfa VAPID_PUBLIC_KEY=<clé publique> VAPID_PRIVATE_KEY=<clé privée> VAPID_SUJET=mailto:contact@carnetpatte.com CRON_SECRET=<le texte secret>
```

(ou dans Supabase → **Edge Functions → Secrets**, avec les mêmes quatre noms). `SUPABASE_URL` et `SUPABASE_SERVICE_ROLE_KEY` sont fournis automatiquement à la fonction : ne les écrivez nulle part.

### 4. Déployer la fonction

```
supabase functions deploy rappels-push --project-ref tiqtmoyxxqzabgaaiwfa --no-verify-jwt
```

`--no-verify-jwt` est voulu : la fonction n'est pas appelée par un utilisateur, mais par `pg_cron`, qui s'identifie avec `CRON_SECRET` (comparé en temps constant ; sans lui la fonction répond 401).

### 5. Créer le secret Vault, puis lancer le SQL
Dans Supabase → **SQL Editor**, une requête à part, avec **le même texte** que `CRON_SECRET` (à ne pas enregistrer dans un fichier du dépôt) :

```
select vault.create_secret('<le même texte secret>', 'rappels_cron_secret');
```

Puis coller **tout** `supabase/etape5.sql` → Run (on peut le relancer sans risque). Ensuite coller `supabase/verifier-etape5.sql` et m'envoyer le résultat si un doute.
Attendu : RLS activée sur les 3 tables, une seule règle « select » par table, rien pour `anon`, 2 tâches `cron` actives, `secret_present = true`.

### 6. Test sur l'iPhone (iOS 16.4 ou plus)
1. Ouvrir carnetpatte.com dans **Safari**, se connecter (page Compte).
2. **Partager → Sur l'écran d'accueil → Ajouter**, puis ouvrir l'appli **depuis son icône**.
3. Rappels (ou Profil) → **Activer les notifications** → Autoriser.
4. Pour ne pas attendre le lendemain : créer un soin avec un rappel **daté d'aujourd'hui**, régler l'heure sur l'heure actuelle ou plus tôt, puis déclencher l'envoi à la main :

```
curl -X POST https://tiqtmoyxxqzabgaaiwfa.supabase.co/functions/v1/rappels-push -H "x-cron-secret: <le texte secret>"
```

   Réponse attendue : `{"comptes":1,"envoyes":1,...}` et la notification sur l'iPhone. Sinon : Supabase → Edge Functions → rappels-push → Logs (la fonction n'y écrit aucun titre ni nom d'animal, seulement des nombres).
5. Toucher la notification : l'appli s'ouvre sur la page Rappels.
6. Rappels → **Désactiver les notifications**, puis relancer la requête 11 de `verifier-etape5.sql` (adresse à remplacer dans l'éditeur, pas dans le fichier) : les trois compteurs doivent valoir 0.

## Ce que ça coûte (offre gratuite de Supabase)
24 appels de fonction par jour (limite : 500 000 par mois), quelques lignes minuscules par compte, rappels passés effacés chaque nuit. Aucun service payant.

## Retour arrière
- Arrêter l'envoi : `select cron.unschedule('carnetpatte-notif-envoi');`
- Masquer les réglages dans l'appli : remettre `VAPID_PUBLIQUE = ''` dans `js/notifications-config.js`.
- Tout effacer côté serveur : chaque personne le fait en désactivant ; supprimer un compte efface ses lignes en cascade.

## Limites connues
- Un appareil dont la permission est retirée dans les réglages du téléphone est oublié par le serveur au premier envoi refusé (erreur 404 ou 410).
- Les notifications partent à une **heure entière** et le jour du rappel ; un rappel créé après l'heure choisie est envoyé à l'heure pleine suivante, le même jour.
- iPhone : uniquement l'appli installée sur l'écran d'accueil, iOS 16.4 ou plus (limite d'Apple).

## Notification de test

Le bouton « Envoyer une notification de test » (carte « Notifications de rappels », quand elles sont activées) envoie d'abord la liste des rappels au serveur, puis appelle la fonction `rappels-push` avec `{ "test": true }` et le jeton de l'utilisateur. La fonction vérifie le jeton, n'écrit qu'aux appareils de ce compte, et `reserver_test_notif` (etape5.sql) limite à 5 essais par heure. Il faut donc relancer `etape5.sql` puis redéployer la fonction (commande ci-dessus). Une erreur de synchronisation des rappels est gardée sur l'appareil et affichée dans la carte.
