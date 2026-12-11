# Sandbox Meta — lecture seule
Configuration Render: META_ADS_SANDBOX_ACCESS_TOKEN, META_ADS_SANDBOX_ACCOUNT_ID, META_ADS_READ_ENABLED=true, META_ADS_LIVE_ENABLED=false, META_ADS_GRAPH_API_VERSION (ou META_GRAPH_API_VERSION), META_APP_SECRET. Ne jamais exposer ces secrets au frontend.
Avec le JWT AutoWorker super_admin: GET /admin/marketing/sandbox/status et GET /admin/marketing/sandbox/campaigns.
Aucune écriture Meta. La connexion ne prouve pas que le compte est un Sandbox: vérifier dans le tableau de bord Meta. Les brouillons locaux restent indépendants. Liste limitée aux 25 premières campagnes.
Avant fusion: npm test -- --runInBand sandbox.service.spec.ts puis npm run build.
