# @avunu/email-relay-worker

**Documentation:** [docs.avunu.net/cloudflare-email/](https://docs.avunu.net/cloudflare-email/) covers the whole Cloudflare Email suite: how it works, deploying the relay, the Frappe/ERPNext, Odoo and WordPress adapters, troubleshooting and the ops API. Its source, with the inbound contract's shared test vectors, is the suite repository [Avunu/cloudflare-email](https://github.com/Avunu/cloudflare-email).

A multi-tenant Cloudflare Worker that carries mail both ways for ERPs. Inbound, it turns Email Routing messages into signed HTTPS pushes to the ERP that owns the recipient's domain — an Odoo database running [`mail_cloudflare`](https://github.com/Avunu/mail-addons/tree/18.0/mail_cloudflare) or a Frappe site running [`cloudflare_email_delivery`](https://github.com/Avunu/cloudflare_email_delivery). Every message is stored in R2 before anything is pushed, and each tenant has its own durable retry queue, so an ERP outage, a wrong secret or a bad deploy can delay a message but never lose it. Outbound, the same ERP posts a message to the relay, signed with the same secret, and the relay sends it through Cloudflare Email Sending — no Cloudflare API token on the ERP.

This package holds all of the logic. Deployments live in a separate fleet repository that supplies, per Worker, a `wrangler.jsonc`, a committed `tenants.json` and one secret per tenant — see [Deployment](#deployment).

## Concepts

| Term   | Meaning                                                                                                                                                                                                                                 |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| worker | One deployment: one wrangler.jsonc, one R2 bucket, one ops token. A shared relay serves many tenants; a dedicated worker serves one.                                                                                                    |
| tenant | One system: an ERP instance, a mail server, or a WordPress site that only sends. A slug, a platform (odoo, frappe, lmtp or wordpress), the domains routed to it or sent from, its tunables — and, as a secret, its inbound URL and key. |
| domain | The routing key: the domain of the envelope recipient. Exact (acme.example) or a wildcard for every subdomain (*.acme.example).                                                                                                         |

A recipient whose domain belongs to no tenant, or to a disabled one, is **rejected at SMTP time** with a fixed reason — the relay never guesses a tenant and never drops mail silently.

## What it exports

```ts
import { createRelay } from "@avunu/email-relay-worker";
import tenants from "./tenants.json";

const relay = createRelay({ tenants });
export default relay.handler; // email() + fetch()
export const { InboxQueue } = relay; // the Durable Object, bound to this table
```

`createRelay({ tenants, keyPrefix? })` validates the table (a bad table throws, so it fails the deploy) and returns the handler plus the `InboxQueue` class the wrapper must re-export under that exact name for `wrangler.jsonc` to bind. Also exported: the zod schemas and helpers (`TenantSchema`, `TenantTableSchema`, `TenantSecretSchema`, `parseTenantTable`, `parseTenantSecret`, `secretNameFor`, `SLUG_PATTERN`, `DOMAIN_PATTERN`), `TenantRegistry`, the record types and `VERSION`. The schemas alone are available from `@avunu/email-relay-worker/tenants`, which runs in plain Node so a fleet's CI can validate its tables with the Worker's own rules.

## How it works

1.  **`email()`** — Email Routing hands over one message for one recipient. The envelope is validated (no control characters, one header line each), the recipient's domain is looked up in the table, and the message is streamed into R2 as `inbox/<tenant>/<ulid>.eml` with `Delivered-To:` and `Return-Path:` prepended exactly as a delivering MTA would write them. Only then is a row inserted into the tenant's `InboxQueue`. A store failure is rethrown, so Cloudflare answers the sending MTA with a temporary failure and it retries.
2.  **`InboxQueue`** — one SQLite-backed Durable Object per tenant (`idFromName(slug)`). Its alarm delivers due rows oldest first, ten per pass, reads the tenant's secret fresh each pass, and applies the outcome in a single `UPDATE … WHERE status = 'pending'` so an operator action racing an in-flight attempt resolves in the database. Delivered rows are purged from R2 and the table after the tenant's `retentionDays`.
3.  **`fetch()`** — the send endpoint (see [Outbound contract](#outbound-contract)), and the ops API, per tenant, behind one bearer token.

## Inbound contract

The same contract, with a receiver checklist and a script that signs a test request, is in the [Inbound contract](https://docs.avunu.net/cloudflare-email/docs/reference/inbound-contract/) guide.

Each attempt is `POST <tenant's inboundUrl>` with the stored message as the body, `redirect: manual`.

| Header                            | Value                                                                                  |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| Content-Type                      | message/rfc822                                                                         |
| X-Email-Relay-Id                  | the row's ULID (stable across attempts — the ERP may deduplicate on it)                |
| X-Email-Relay-Tenant              | the tenant slug                                                                        |
| X-Email-Relay-Timestamp           | Unix seconds, fresh per attempt                                                        |
| X-Email-Relay-Signature           | v1= + hex HMAC-SHA256(secret, "<timestamp>." + body bytes)                             |
| X-Email-Relay-Envelope-From / -To | the SMTP envelope (percent-encoded if not printable ASCII; From is empty for a bounce) |
| X-Email-Relay-Attempt             | 1-based attempt number                                                                 |
| User-Agent                        | email-relay-worker/<version>                                                           |
| CF-Access-Client-Id / -Secret     | only when the tenant's secret carries an Access service token                          |

The body already contains `Delivered-To` (the envelope recipient — the ERP should check its domain is one it owns) and `Return-Path` (`<>` for a bounce) as its first two header lines.

Verification, as both ERP integrations do it:

```python
expected = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
ok = hmac.compare_digest(signature, f"v1={expected}") and abs(time.time() - int(timestamp)) <= 300
```

Sign the timestamp string exactly as received. The cross-implementation vector every side pins: `HMAC("key", 1700000000, b"hello")` → `v1=4d583a269f4f276a3fa80ff31b5a01879a848096983222a17893d198418939aa`.

Replay protection is the timestamp window; within it a replayed request is a no-op because the ERPs deduplicate (Odoo on the message's own `Message-ID`, Frappe on the relay id). The `v1=` prefix exists so a `v2=` that also signs the relay id can be introduced without a flag day.

The ERP answers with JSON — `{"ok": true, "remote_ref": "<record id or name>" | null, "id": "<relay id>"}` on success, `{"ok": false, "error": "<one line>"}` otherwise. Frappe's `{"message": …}` wrapper and `{"exception": …}` error shape are understood, as are the pre-contract `thread_id` (Odoo) and `communication` (Frappe) fields.

| ERP responds                                           | Row becomes                                                   |
| ------------------------------------------------------ | ------------------------------------------------------------- |
| 2xx                                                    | delivered — remoteRef recorded when present                   |
| 408, 429, 5xx, timeout, network error                  | pending — retried on the schedule; dead once attempts run out |
| any other 4xx, or a 3xx (redirects are never followed) | rejected — parked for an operator                             |

The ERP-side URLs the fleet expects: Odoo `https://<odoo>/mail_cloudflare/inbound/<key>`; Frappe `https://<site>/api/method/cloudflare_email_delivery.api.inbound?key=<key>`. Both embed a per-server key generated by the ERP, so the URL itself is a secret.

## Outbound contract

`POST /send/<slug>` sends one message through the Worker's `send_email` binding. The body is the JSON request body of Cloudflare's [Email Sending REST API](https://developers.cloudflare.com/email-service/api/send-emails/rest-api/) (`from`, `to`, `cc`, `bcc`, `reply_to`, `subject`, `text`, `html`, `headers`, `attachments`), at most 5 MiB, and the answer has that API's shape too: `{"success", "errors": [{"code", "message"}], "messages", "result"}`. The binding reports no per-recipient outcome, so a success lists every recipient under `result.queued`.

| Header                  | Value                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| X-Email-Relay-Id        | 16–64 characters of `A-Za-z0-9_-`: new for each message, repeated when a request is retried |
| X-Email-Relay-Timestamp | Unix seconds, within 300 s of the relay's clock                                             |
| X-Email-Relay-Signature | v1= + hex HMAC-SHA256(secret, "send.<timestamp>.<id>." + body bytes)                        |

The secret is the tenant's one `secret`, the same key its deliveries are signed with. The `send.` prefix keeps the directions apart: a signature from one never verifies in the other. The vector every side pins: key `key`, timestamp `1700000000`, id `0123456789abcdef`, body `hello` → `v1=5857988a9e1ecc94b4afe14f9486faaf347e04c229f3dca64c0003f40954779a`.

The sender's domain must be one of the tenant's `domains`, by the rule inbound mail is routed with, or one of its `sendDomains`, so a tenant can never send as another unless the table says so. An id is remembered for an hour: repeating a request that was sent returns the first answer and sends nothing. A failed send may be retried under the same id.

| Status   | Meaning                                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 200      | Email Sending accepted the message                                                                                                |
| 400, 413 | The message is malformed, or over 5 MiB                                                                                           |
| 401      | Unknown tenant, bad signature or stale timestamp (the answer never says which)                                                    |
| 403      | Nothing from this tenant can be sent: it is disabled, the Worker has no `send_email` binding, or Cloudflare suspended the account |
| 422      | This message was refused: a sender outside the tenant's domains, or Cloudflare's own refusal, with its `E_…` code                 |
| 429, 5xx | Try again: a sending limit, a request with this id still in progress (`Retry-After`), or Email Sending unavailable                |

`POST /send/<slug>/verify`, signed the same way over an empty body, checks the secret and the binding without sending; the ERPs' connection tests use it.

## Tenant model

A tenant is one ERP instance. Its public half is a row in the fleet's committed `tenants.json` (a slug, a platform, the domains routed to it and its retry and retention settings); its secret half is one Worker secret named `TENANT_<SLUG>` (`acme-eu` → `TENANT_ACME_EU`) holding the inbound URL, the HMAC secret and, optionally, a Cloudflare Access service token. A domain belongs to one tenant, which receives its mail and may send from it. `sendDomains` lists further domains a tenant may only send from, and those may belong to another tenant too: a WordPress site usually sends from the domain its ERP receives on. A tenant with `sendDomains` and no `domains` receives nothing, and its secret needs no `inboundUrl`.

A table that breaks a rule (a duplicate slug, a domain claimed twice, a wildcard that covers another tenant's domain) fails `createRelay()`. A missing or malformed secret parks only that tenant's rows as `pending`, with no attempt charged, and logs `tenant_config_error` once a minute until it is fixed; fixing it needs no redeploy. Every field, default and limit is in [Tenants and secrets](https://docs.avunu.net/cloudflare-email/docs/reference/tenants/).

## Ops API

`GET /health` is public. Everything else needs `Authorization: Bearer <OPS_TOKEN>` (≥ 32 characters; while it is unset or shorter, every ops route answers 404) and lets an operator list tenants with their queue counts, list and read a tenant's rows, download the stored `.eml`, requeue one row or every `dead` or `rejected` row, and delete a row. One token per Worker — tenants never receive it. The ops API lives on the Worker's `workers.dev` hostname; for an extra layer, put an Access policy in front of it. The routes, the row fields and the log events are in the [Ops API reference](https://docs.avunu.net/cloudflare-email/docs/reference/ops-api/).

## Deployment

A Worker is three files in the fleet — `index.ts` (the wrapper above), `tenants.json` and `wrangler.jsonc` (the name, the account, the `INBOX` R2 binding, the `INBOX_QUEUE` Durable Object binding and its `new_sqlite_classes` migration, and, to send, `"send_email": [{ "name": "EMAIL" }]`) — plus, once per Worker, an R2 bucket (with a lifecycle rule as a safety net for the purge) and the `OPS_TOKEN` secret, and, once per tenant, a `TENANT_<SLUG>` secret and the Email Routing rules that send its addresses to the Worker. Email Routing can only hand mail to a Worker in the **same Cloudflare account as the zone**, which is what decides between the shared relay and a dedicated Worker for a client that owns its account.

Sending works from domains onboarded for Email Sending in the Worker's own account; leave the binding out for a relay that only receives. If an Access policy covers the Worker's hostname, exempt `/send/*`: the signature is its authentication.

Requires the Workers Paid plan (Durable Objects). No `nodejs_compat`: the relay uses Web APIs only. The walk-through, with the Wrangler configuration and every command, is [Deploying the relay](https://docs.avunu.net/cloudflare-email/docs/deploying-the-relay/).

## Develop & test

```bash
npm ci
npm run check           # oxfmt + oxlint (incl. type-aware) + tsc, unit and integration configs
npm test                # unit (Node) + integration (workerd: R2, Durable Object, alarm, ops API)
cp .dev.vars.example .dev.vars   # then edit TENANT_DEV to point at a local ERP
npm run dev             # wrangler dev with dev/tenants.json
curl -X POST 'http://localhost:8787/cdn-cgi/local/email?from=alice@example.com&to=support@dev.test' \
     -H 'Content-Type: message/rfc822' --data-binary @test/fixtures/simple.eml
```

The integration suites run the relay against a fake Odoo and a fake Frappe with four fixture tenants (`alpha` odoo, `beta` frappe, `gamma` disabled, `delta` with a broken secret); see `test/integration/outbound.ts`.

## Publishing

Conventional Commits on `main` drive release-please; merging the release PR tags `v<version>` and publishes to npm. `src/version.ts` carries the version the relay sends as its `User-Agent`.

## Part of the Cloudflare Email suite

Four open-source projects work together to give business systems email without SMTP credentials or IMAP polling. Their shared documentation, the inbound contract and its test vectors live in the suite repository, [Avunu/cloudflare-email](https://github.com/Avunu/cloudflare-email), which links each project in as a submodule:

| Project                                                                           | Role                                                                                                                             |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [email-relay-worker](https://github.com/Avunu/email-relay-worker)                 | Multi-tenant Worker: stores each inbound message in R2 and delivers it with signed, retried requests; sends for the same systems |
| [cloudflare_email_delivery](https://github.com/Avunu/cloudflare_email_delivery)   | Frappe and ERPNext adapter                                                                                                       |
| [mail_cloudflare](https://github.com/Avunu/mail-addons/tree/18.0/mail_cloudflare) | Odoo adapter                                                                                                                     |
| [wordpress-cloudflare-email](https://github.com/Avunu/wordpress-cloudflare-email) | WordPress plugin: outbound mail and a delivery log                                                                               |

Need it set up for your business? [Avunu](https://avunu.net) can help.

## Trademarks

Cloudflare is a trademark of Cloudflare, Inc. This project is not affiliated with or endorsed by Cloudflare.
