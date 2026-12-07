# Synchronisation automatique des publications Meta

## Fonctionnement

- La connexion Facebook récupère aussi `instagram_business_account{id,username}` pour détecter un compte Instagram professionnel associé à la Page sélectionnée.
- À la connexion, le frontend lance une première synchronisation.
- Les publications Facebook sont resynchronisées lors d'un webhook Page `feed`.
- Les nouvelles publications Facebook sont récupérées immédiatement via le webhook Page `feed` (avec un contrôle périodique léger en secours).
- Les comptes Instagram professionnels liés sont contrôlés automatiquement toutes les 60 secondes : Meta ne documente pas de webhook générique de nouvelle publication Instagram.
- Les publications sont enregistrées automatiquement dans la collection MongoDB `metapublications`, avec une clé unique boutique + plateforme + identifiant source pour éviter les doublons. La rubrique « Publications Meta » devient un écran de consultation ; l'ouverture de cette rubrique n'est pas nécessaire pour déclencher la synchronisation.
- Gemini analyse le texte des légendes uniquement. Il ne voit pas le contenu des images dans cette première version.
- Un produit est créé automatiquement seulement si Gemini identifie un nom, un prix explicitement en euros et une confiance d'au moins 85 %. Le stock initial est toujours zéro : il faut le renseigner avant toute vente.
- Les publications candidates sans prix en euros explicite restent dans la file « Publications détectées » pour vérification. Les devises MGA/Ar et les devises inconnues ne sont pas converties automatiquement, car le catalogue actuel affiche les prix en EUR.

## Autorisations Facebook Login

Le flux demande notamment :

- `pages_show_list`
- `pages_manage_metadata`
- `pages_read_engagement`
- `pages_read_user_content`
- `pages_manage_engagement`
- `pages_messaging`
- `instagram_basic`

Les autorisations avancées et l'accès aux données des comptes qui ne sont pas des rôles de test peuvent nécessiter la vérification et l'approbation de l'application Meta.

## Configuration Meta Developer

1. Dans Facebook Login, activer les autorisations demandées ci-dessus.
2. Dans Webhooks, configurer l'objet Page et le champ `feed` (les champs `messages` et les autres abonnements existants restent activés).
3. Vérifier que l'URL webhook publique et `META_VERIFY_TOKEN` correspondent.
4. Configurer `META_APP_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_GRAPH_API_VERSION` et `GEMINI_API_KEY` dans l'environnement backend.
5. Vérifier que le compte Instagram est de type Business ou Creator et qu'il est relié à la Page Facebook choisie.

## Limites connues de cette version

- L'import initial est borné à 10 pages de 100 publications par plateforme pour maîtriser les quotas Graph API.
- La synchronisation automatique Instagram a une latence nominale maximale d'environ 60 secondes lorsque le backend est actif. Les quotas Meta, les permissions et la disponibilité du service peuvent augmenter ce délai.
- Les publications sans légende exploitable ne peuvent pas être classées par le modèle dans cette version.
- Les publications candidates en attente de vérification ne sont pas ajoutées aux produits disponibles.
- Les appels Meta restent soumis aux permissions, quotas et limites d'accès accordés à l'application.
