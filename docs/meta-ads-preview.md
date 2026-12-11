# AutoWorker Ads — preview

Draft creation and listing are local MongoDB operations. There are no Meta campaign writes, activation, payments or ad delivery. The account discovery endpoint is read-only, requires shop owner JWT, an active shop and a Facebook user token matching the existing shop binding. Tokens are not persisted.

To enable account discovery on Render after obtaining Meta permission:
- META_ADS_READ_ENABLED=true
- META_ADS_GRAPH_API_VERSION=v27.0 (verify current supported version for your Meta app)
- Existing META_APP_ID and META_APP_SECRET must match the frontend Facebook app.

Request ads_read permission / relevant Marketing API access; for external merchants verify App Review, Advanced Access and Tech Provider requirements. Account results represent accounts accessible by the connected Facebook user, not a verified association with a specific Page. Only the first 50 are listed; UI indicates additional pages. Drafts are indicative MGA budgets, not Meta-approved budgets, and no automatic conversion is performed. No paid functionality or campaign publishing is implemented in this preview.

Test: npm test -- --runInBand marketing.service.spec.ts; npm run build.
