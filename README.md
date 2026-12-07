# API Standardiste

API NestJS multi-boutiques avec authentification JWT, MongoDB, gestion des boutiques et intégrations Meta/Stripe.

## Configuration et démarrage

Définissez les variables dans l’environnement du processus backend (ou dans un fichier `.env` local non versionné) :

| Variable | Requise pour | Détail |
| --- | --- | --- |
| `MONGODB_URI` | Démarrer l’API | URI MongoDB |
| `JWT_SECRET` | Démarrer l’API | Secret aléatoire d’au moins 32 caractères |
| `SUPER_ADMIN_EMAIL` | Créer le compte principal | Adresse e-mail du propriétaire SaaS |
| `SUPER_ADMIN_PASSWORD` | Créer le compte principal | Mot de passe d’au moins 12 caractères |
| `META_TOKEN_ENCRYPTION_KEY` | Lier une page Meta | Clé AES-256 en hexadécimal (64 caractères) |
| `GEMINI_API_KEY` | Assistant IA | Clé Gemini |
| `META_APP_ID` | Configuration Meta | Identifiant de l’application Meta |
| `META_APP_SECRET` | Configuration Meta | Secret de l’application Meta |
| `META_GRAPH_API_VERSION` | API Graph Meta | Version activée pour l’application, par défaut `v21.0` |
| `META_VERIFY_TOKEN` | Webhook Meta | Jeton de vérification choisi pour le webhook |
| `STRIPE_SECRET_KEY` | Facturation | Clé secrète Stripe |
| `STRIPE_PRICE_IDS` | Offres Stripe | Identifiants Price récurrents séparés par des virgules |
| `STRIPE_WEBHOOK_SECRET` | Synchronisation Stripe | Secret de signature du webhook |
| `FRONTEND_URL` | Liens de paiement/invitation | Origine du frontend; défaut `http://localhost:5173` |
| `PORT` | Facultative | Port HTTP; défaut `3000` |

Générez des secrets aléatoires plutôt que de réutiliser les valeurs d’exemple. Pour obtenir une clé de chiffrement Meta en hexadécimal : `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Configurez le résultat comme `META_TOKEN_ENCRYPTION_KEY` dans l’environnement backend : il doit contenir exactement 64 caractères hexadécimaux. Cette clé serveur est distincte du jeton d’accès Meta que le propriétaire saisit dans l’interface; ne mettez pas le jeton Meta dans `META_TOKEN_ENCRYPTION_KEY`. Redémarrez le backend après configuration. Gardez cette clé stable, car sa rotation sans rechiffrer les jetons stockés les rendrait illisibles.

Le compte super-administrateur est créé au démarrage lorsque les deux variables `SUPER_ADMIN_*` sont renseignées et qu’aucun utilisateur n’existe déjà avec cette adresse. Ajoutez-les à l’environnement backend local, redémarrez l’API, puis connectez-vous sur le frontend avec cette adresse et ce mot de passe. Si le compte existe déjà, son mot de passe n’est pas modifié par les redémarrages; il n’existe pas encore de route de réinitialisation de mot de passe.

```bash
npm install
npm run start:dev
```

Le frontend Vite relaie `/api/*` vers le backend local et enlève le préfixe `/api`.

## Authentification et rôles

Toutes les routes de gestion nécessitent `Authorization: Bearer <JWT>`. Un propriétaire peut créer son compte depuis l’inscription publique; l’administrateur peut aussi créer une boutique et inviter son propriétaire ou ses collaborateurs. Les invitations expirent après 72 heures et ne peuvent être utilisées qu’une fois. Les mots de passe sont stockés sous forme de hash.

| Rôle | Accès |
| --- | --- |
| `super_admin` | Vue globale, configuration, création/activation/suspension des boutiques |
| `shop_owner` | Commandes, catalogue, conversations, Meta, livraison/paiement, collaborateurs et facturation |
| `preparateur` | Lecture des commandes, création/actualisation des commandes, lecture du catalogue et mise à jour des stocks |
| `conseiller` | Lecture des commandes et des conversations, mise à jour du statut des conversations |

Pour les comptes de boutique, le serveur déduit le `shopId` du JWT; un `shopId` fourni par le client ne peut pas étendre leur accès. Le super-administrateur doit préciser `shopId` pour lire les données d’une boutique. Les secrets globaux ne sont jamais modifiables depuis l’API et ne sont jamais renvoyés au frontend.

## Routes principales

### Authentification

- `POST /auth/login` — `{ "email": "...", "password": "..." }`
- `POST /auth/register` — `{ "name": "...", "email": "...", "password": "...", "shopName": "..." }`; crée un compte propriétaire et sa boutique, puis retourne un JWT. Le mot de passe doit avoir au moins 12 caractères et 72 octets maximum.
- `POST /auth/accept-invitation` — `{ "token": "...", "name": "...", "password": "..." }`
- `GET /auth/me` — identité et rôle associés au JWT.

L’inscription publique crée une boutique active avec un abonnement initialement inactif. Les adresses déjà inscrites ou ayant une invitation en attente doivent utiliser le compte existant ou le lien d’invitation.

### Administration super-admin

- `GET /admin/overview` — boutiques, commandes, messages, webhooks et état des intégrations.
- `GET /admin/configuration` — état de configuration uniquement, sans valeurs secrètes.
- `GET /admin/shops` — boutiques clientes.
- `POST /admin/shops` — `{ "name": "...", "ownerEmail": "..." }`; retourne le lien d’invitation du propriétaire.
- `PATCH /admin/shops/:shopId/status` — `{ "status": "active" | "suspended" }`.

### Boutique

- `GET /shop/settings` et `PATCH /shop/settings` — nom, zones/tarifs de livraison et instructions de paiement.
- `POST /shop/meta/facebook/pages` — échange le jeton utilisateur Facebook Login côté serveur et retourne les Pages accessibles (IDs/noms uniquement).
- `POST /shop/meta/facebook/connect` — vérifie la Page sélectionnée, récupère son jeton côté serveur, l’abonne aux champs `messages,feed`, puis chiffre et stocke le jeton de Page.
- `GET /shop/collaborators` — membres et invitations en attente.
- `POST /shop/collaborators/invitations` — `{ "email": "...", "role": "preparateur" | "conseiller" }`; retourne le lien d’invitation à transmettre.

Facebook Login requiert `META_APP_ID` et `META_APP_SECRET` dans le backend, ainsi que l’ID public identique dans `VITE_META_APP_ID` côté frontend. Configurez l’URL du webhook `https://<domaine-api>/webhook/meta` et les champs Page `messages` et `feed` dans le tableau de bord Meta. Les autorisations `pages_show_list`, `pages_manage_metadata`, `pages_read_engagement`, `pages_manage_engagement` et `pages_messaging` doivent être accordées et, selon le mode de l’application, approuvées par Meta. Le backend et le SDK frontend doivent utiliser la même version Graph (`META_GRAPH_API_VERSION` et `VITE_META_GRAPH_API_VERSION`).

### Commandes, produits et conversations

- `GET /orders?shopId=...`, `POST /orders`, `PATCH /orders/:orderId`
- `GET /products?shopId=...`, `POST /products`, `PATCH /products/:productId`, `PATCH /products/:productId/stock`
- `GET /conversations?shopId=...`, `POST /conversations`, `PATCH /conversations/:conversationId`

Les routes GET acceptent `shopId` uniquement pour la consultation super-admin. Les écritures sont toujours limitées à la boutique authentifiée. Les routes POST/PATCH exigent les rôles indiqués dans le tableau ci-dessus.

### Facturation et webhooks

- `GET /billing/plans`, `GET /billing/subscription`, `POST /billing/checkout`, `POST /billing/portal` — accès propriétaire de boutique.
- `POST /billing/webhook` — webhook Stripe, vérifié avec `STRIPE_WEBHOOK_SECRET`.
- `GET /webhook/meta` et `POST /webhook/meta` — validation et événements Meta.

Stripe utilise les Price IDs récurrents de `STRIPE_PRICE_IDS`. Les événements Stripe mettent à jour le statut et la période d’abonnement dans MongoDB. Les webhooks Meta vérifient `X-Hub-Signature-256` avec `META_APP_SECRET` sur le corps brut de la requête avant tout traitement, puis retrouvent la boutique liée à la page et utilisent son jeton chiffré.
