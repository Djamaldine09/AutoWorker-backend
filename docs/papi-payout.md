# Papi Payout — phase 1
Local simulations only. No POST to Papi, no actual wallet balance or order status changes. Shop settings and simulations are isolated by authenticated shopId. Existing billing is unchanged.

Optional admin-only read endpoints are off by default:
PAPI_PAYOUT_READ_ENABLED=false
PAPI_PAYOUT_SANDBOX_API_KEY=
Use a verified dedicated sandbox application key only. Never commit credentials. See https://docs.papi.mg/docs/api/payout/

Run npm run build and npm test -- --runInBand payout.rules.spec.ts. Verify tenant isolation, duplicate references, role guards, error cases and unchanged billing before merging. Real sandbox payouts, signed webhooks, reconciliation, verified beneficiary and accounting ledger are not implemented.
