// Clé PUBLIQUE des notifications (Web Push, « VAPID »). Elle est publique par conception, comme la clé « publishable » de Supabase :
// elle sert seulement à dire au navigateur quel serveur a le droit de lui écrire. La clé PRIVÉE correspondante n'est JAMAIS ici :
// elle vit dans les secrets de la fonction Supabase « rappels-push » (voir NOTIFICATIONS.md). Un test refuse de publier si elle apparaît dans le site.
//
// Tant que cette valeur est vide, l'appli n'affiche aucun réglage de notifications et ne demande jamais rien au navigateur.

export const VAPID_PUBLIQUE = 'BHurnDeBKNo65TCJV4cvCvqqARMTywifvM41qSEOkqQbjlkWRbJlFcngunfvOw2bND6PngZk8r977gdQoFcskOE';
