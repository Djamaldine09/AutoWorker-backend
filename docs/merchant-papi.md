# Paiements Papi par boutique

Chaque propriétaire configure sa propre application marchande dans Paramètres > Paiements automatiques Papi. La clé API et le secret de signature (pwhsec_...) sont chiffrés avec META_TOKEN_ENCRYPTION_KEY. Les clés ne sont jamais renvoyées au navigateur après enregistrement. Les clés PAPI_API_KEY / PAPI_WEBHOOK_SECRET de facturation AutoWorker ne sont pas utilisées.

Pour les nouvelles commandes privées en MGA (montant entier >= 300 Ar), AutoWorker crée un lien Papi unique. Le client choisit un moyen de paiement disponible dans l'application marchande. Le lien est valable 24 heures. Aucun paiement en EUR ni conversion automatique n'est pris en charge par cette intégration. Le client peut envoyer une capture, mais la confirmation automatique repose exclusivement sur le statut authentifié Papi.

Callback par défaut : https://autoworker-backend.onrender.com/orders/papi/webhook
Variable facultative : MERCHANT_PAPI_CALLBACK_URL (URL HTTPS de ce callback si le backend change d'adresse).

La notification est vérifiée avec le secret individuel, puis le backend relit le statut auprès de Papi avec la clé de cette commande. Il vérifie le montant, la devise, la référence et le jeton de notification, refuse les transactions de test, puis confirme atomiquement une seule fois. Une tâche périodique relit les liens en attente et récupère les notifications perdues. Le message client est envoyé par Meta avec le compte de messagerie d'origine; les règles Meta de fenêtre de messagerie restent applicables. Les tentatives de notification sont limitées à 24 heures après confirmation. En cas d'échec, le tableau des commandes affiche la notification en attente. Une panne au moment exact où Meta accepte un envoi mais avant la sauvegarde peut entraîner un doublon.

Les transferts manuels hors lien Papi, les commandes déjà créées sans référence Papi et les commandes en EUR continuent de suivre le circuit de justificatif manuel ou le vérificateur externe déjà configuré. Un lien expiré ou désactivé n'est pas renouvelé automatiquement : vérifier le compte Papi avant de recréer un lien/commande. Les anciennes clés restent chiffrées sur les commandes existantes pour permettre la réconciliation, mais la révocation de ces clés chez Papi peut empêcher celle-ci.

La configuration des clés dans AutoWorker ne certifie pas leur validité : effectuer un test de création, puis une transaction réelle de faible montant sur le compte marchand et vérifier l'état de la commande, le destinataire et la notification. Ne pas utiliser un paiement test pour confirmer une vente réelle.

Documentation officielle : https://docs.papi.mg/docs/quickstart/ ; https://docs.papi.mg/docs/api/get-payment-link-status/ ; https://docs.papi.mg/docs/developper-guide/securing-notifications/
