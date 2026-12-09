# Vérification des paiements des commandes

Le workflow de commande par Messenger / Instagram enregistre la commande en attente de paiement, puis demande une image du justificatif (PNG, JPEG ou WebP, 4 Mio maximum). Le montant attendu inclut la livraison. La capture est accessible uniquement au propriétaire de la boutique depuis Commandes. Les données sont conservées dans la commande ; le contenu de l'image n'est pas inclus dans la liste des commandes.

## États

- `awaiting` : paiement attendu.
- `review` : capture reçue, fonds non vérifiés.
- `rejected` : justificatif refusé ou référence réutilisée.
- `verified` : réception réelle attestée par le prestataire ou vérifiée par le propriétaire.

La commande passe à `confirmed` uniquement après vérification. La référence et l'identifiant de transaction vérifiés sont protégés par des index uniques MongoDB. Si plusieurs commandes sont en attente pour le même contact, le client doit indiquer la référence de commande dans la légende de la capture.

## Vérification automatique (intégration à configurer)

Définir dans l'environnement backend, sans les placer dans le code frontend :

- `ORDER_PAYMENT_VERIFY_URL` : URL HTTPS d'un service de confiance interrogeant le compte marchand ou le prestataire de paiement.
- `ORDER_PAYMENT_VERIFY_TOKEN` : secret Bearer de ce service.

Le service doit vérifier la transaction dans une source de paiement indépendante, associer le compte destinataire à la boutique et vérifier la liaison réelle à la commande. Il ne doit jamais déduire le statut de paiement de la capture ni simplement renvoyer les valeurs de la requête.

AutoWorker envoie un POST JSON authentifié avec `shopId`, `orderId`, `reference` et `provider`. Pour confirmer une transaction réglée, le service doit renvoyer :

```json
{
  "status": "settled",
  "recipientVerified": true,
  "shopId": "<identifiant boutique>",
  "orderId": "<identifiant commande>",
  "reference": "<référence exacte du paiement>",
  "transactionId": "<identifiant stable et globalement unique chez le vérificateur>",
  "amount": 1945,
  "currency": "EUR",
  "paidAt": "2026-12-09T07:00:00.000Z"
}
```

Le montant doit être exprimé dans l'unité monétaire principale, sans conversion ni frais supplémentaires. La date doit correspondre au paiement réel, postérieur à la création de la commande. Toute divergence, absence de règlement, indisponibilité de la source ou absence de configuration maintient la commande en attente. Le client reçoit une notification immédiate quand le prestataire confirme le paiement au cours du traitement de la capture. Une nouvelle capture peut être envoyée si la vérification n'a pas encore abouti.

Aucun prestataire marchand n'est connecté par cette implémentation. Le système Papi/Stripe de facturation de l'abonnement AutoWorker ne doit pas être utilisé comme preuve des paiements des clients des boutiques.

## Vérification manuelle

Dans Commandes, le propriétaire ouvre la capture et contrôle la référence, le montant et la devise dans son compte de paiement. Il peut confirmer la réception réelle ou refuser la capture. Le statut de commande et de paiement sont alors mis à jour. Cette action manuelle ne déclenche pas de notification Meta dans cette version.

Ne jamais livrer une commande sur la seule apparence d'une image. Les images de paiement peuvent contenir des données personnelles : limiter leur accès et prévoir une durée de conservation adaptée au commerce.
