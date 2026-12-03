# Pulse multilingual: optional Cloudflare translation drafts

Status: CODE ONLY. Not deployed, authorized or configured.

This independent Worker provides drafts for FUTURE texts only. Existing catalog,
packages and quote templates are manually translated inside ContentTranslation.

## Required activation (Cloudflare owner login)

- Keep Cloudflare Workers on the FREE plan; do not configure a paid fallback.
- Create a Cloudflare Zero Trust Access application restricted to authorized admins,
  protecting the exact Worker hostname; deny unprotected workers.dev aliases.
- Clone wrangler.example.toml to wrangler.toml and replace the Access team and
  audience. The SQLite-backed QUOTA Durable Object is bound and migrated by
  wrangler configuration; **do not create a KV quota counter**. Set ALLOWED_EMAILS
  as a Worker secret, never in the Git repository.
- Deploy using wrangler after signing in to the owner's Cloudflare account.
- Set the Base44 Vite environment variable VITE_TRANSLATION_WORKER_URL to the
  protected HTTPS origin. Avoid introducing Base44 backend functions or InvokeLLM.
- Test Cloudflare Access login by opening the protected /connect URL in a new
  first-party tab; then test cross-origin OPTIONS and credentialed POST from Pulse,
  particularly Safari/iOS and Android. Access may itself intercept browser CORS
  preflight; configure the Access application's preflight/CORS behavior securely
  and confirm the JWT is still required on the actual POST. Browsers may block
  third-party cookies; fail closed and do not enable the integration unless verified.
- Compare at least 30 actual business texts with the in-house approved glossary.

API: POST /translate; JSON body with source and kind. The response is a
DRAFT only. Never silently store it or publish it without an admin review.
Rate limiting uses one SQLite Durable Object transaction for both an account-wide
30-draft UTC daily cap and individually hashed admin counters. Concurrent requests
cannot bypass the cap in the same Worker account. No customer text, email or IP
is written to quota storage. Worker code does not log translation content.
The app-level draft cap does NOT prove a zero-dollar account limit: confirm that
Cloudflare Workers and Workers AI are on the intended free tier, verify billing
and model availability, and do not enable any paid fallback or upgrade.

If Access, the atomic QUOTA binding, model or origin are missing, the endpoint
fails closed and remains unavailable.
If a model changes numbers, URLs, placeholders, or HTML tags/attributes,
the draft is rejected. Hebrew originals remain unchanged. No credit card
charge, business write, customer notification or quote is made by this code.

## 2026-12-03 live account audit (activation blocked)

The connected Cloudflare account was available and had no Worker scripts or KV
namespaces. Cloudflare Access returned `access.api.error.not_enabled`: an Access
organization has not been enabled in the account. The connector also lacked
`billing:read`, preventing verification of the active plan and billable AI
limits. As a result, **no Worker was deployed, no unprotected URL was created,
no production endpoint was configured, and no Workers AI inference was run**.
The Base44 client remains disabled until a verified, protected deployment is
available. Existing L80 live device and signed-PDF acceptance also remains open.

## Activation verification checklist

1. Enable Cloudflare Zero Trust Access under the intended free plan; restrict a
   dedicated protected worker hostname to explicitly authorized admins, verify
   the correct Access JWT audience and disable all unprotected aliases.
2. Obtain account billing read access, verify zero-cost limits for Workers,
   Durable Objects and the actual Workers AI model. Do not enable billing or a
   paid fallback merely to complete setup.
3. Confirm the model exists and its response schema with a synthetic-only test;
   verify origin-specific OPTIONS and credentialed POST across desktop/iPhone.
4. Verify concurrent quota requests stop at 30/day globally and that quota
   errors prevent AI calls. Run the 30 representative, authorized noncustomer
   Hebrew samples against approved terminology before any real text is sent.
5. Only after authenticated tests pass, set `VITE_TRANSLATION_WORKER_URL`, run
   regression/build/release gates and independently verify published revision.

Official docs:
https://developers.cloudflare.com/workers-ai/platform/pricing/
https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
