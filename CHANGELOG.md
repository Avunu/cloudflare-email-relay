# Changelog

## [2.1.0](https://github.com/Avunu/cloudflare-email-relay/compare/cloudflare-email-relay-v2.0.1...cloudflare-email-relay-v2.1.0) (2026-12-21)


### Features

* an lmtp platform, for a mail server behind cloudflare-email-lmtp ([#72](https://github.com/Avunu/cloudflare-email-relay/issues/72)) ([eac35e1](https://github.com/Avunu/cloudflare-email-relay/commit/eac35e1bdfbd94b8c19ad42be4f513905a835dc4))


### Bug Fixes

* **deps:** Bump @cloudflare/workers-types ([#74](https://github.com/Avunu/cloudflare-email-relay/issues/74)) ([a0dd451](https://github.com/Avunu/cloudflare-email-relay/commit/a0dd451d75dc0542eb0441caa4bad3b69dd5a865))
* **deps:** Bump @cloudflare/workers-types ([#78](https://github.com/Avunu/cloudflare-email-relay/issues/78)) ([aa72f71](https://github.com/Avunu/cloudflare-email-relay/commit/aa72f71472fb059a0e2d1a5ce97c4f109edffff1))
* **deps:** Bump @cloudflare/workers-types ([#80](https://github.com/Avunu/cloudflare-email-relay/issues/80)) ([36a82f4](https://github.com/Avunu/cloudflare-email-relay/commit/36a82f4a6703b43e2c847bf2ebfd7efef625a9da))
* **deps:** Bump actions/setup-node ([#69](https://github.com/Avunu/cloudflare-email-relay/issues/69)) ([288768b](https://github.com/Avunu/cloudflare-email-relay/commit/288768bb331e1f536422739ae1fcddc8caf791bc))
* **deps:** Bump googleapis/release-please-action ([#76](https://github.com/Avunu/cloudflare-email-relay/issues/76)) ([db135bd](https://github.com/Avunu/cloudflare-email-relay/commit/db135bdb72a84ca8a1e1548d696069e8ef499eae))
* **deps:** Bump the npm group with 2 updates ([#64](https://github.com/Avunu/cloudflare-email-relay/issues/64)) ([bd3c0af](https://github.com/Avunu/cloudflare-email-relay/commit/bd3c0af33fcdebbe4ae52274218cf06e6397d21f))
* **deps:** Bump the npm group with 2 updates ([#65](https://github.com/Avunu/cloudflare-email-relay/issues/65)) ([77fa962](https://github.com/Avunu/cloudflare-email-relay/commit/77fa962f6cb1ed4c8b976c48e734563dfb8090f4))
* **deps:** Bump the npm group with 2 updates ([#66](https://github.com/Avunu/cloudflare-email-relay/issues/66)) ([d71b381](https://github.com/Avunu/cloudflare-email-relay/commit/d71b3814259d34c75fd9a37802d6ef49452cc7b4))
* **deps:** Bump the npm group with 2 updates ([#67](https://github.com/Avunu/cloudflare-email-relay/issues/67)) ([1a155cb](https://github.com/Avunu/cloudflare-email-relay/commit/1a155cbab526b9be4368a42068f0b510bbc761e2))
* **deps:** Bump the npm group with 2 updates ([#68](https://github.com/Avunu/cloudflare-email-relay/issues/68)) ([437a2eb](https://github.com/Avunu/cloudflare-email-relay/commit/437a2ebee85c3614cbc3d16f068fb87fbf0856e0))
* **deps:** Bump the npm group with 2 updates ([#70](https://github.com/Avunu/cloudflare-email-relay/issues/70)) ([406749a](https://github.com/Avunu/cloudflare-email-relay/commit/406749a94aa7a10a7c546cfe17b288bfc108895d))
* **deps:** Bump the npm group with 2 updates ([#79](https://github.com/Avunu/cloudflare-email-relay/issues/79)) ([0fe64e3](https://github.com/Avunu/cloudflare-email-relay/commit/0fe64e3a12eeff9eb6b7ffc7cc4a5c464016b85b))
* **deps:** Bump the npm group with 4 updates ([#75](https://github.com/Avunu/cloudflare-email-relay/issues/75)) ([cc9d209](https://github.com/Avunu/cloudflare-email-relay/commit/cc9d2095c5cc5ddc8eba4b33ede054f07f5fed95))
* **deps:** Bump wrangler from 4.171.1 to 4.172.1 in the npm group ([#77](https://github.com/Avunu/cloudflare-email-relay/issues/77)) ([6b11290](https://github.com/Avunu/cloudflare-email-relay/commit/6b1129016f41d5a54ce1edff6cf81959c7ea6916))

## [2.0.1](https://github.com/Avunu/cloudflare-email-relay/compare/cloudflare-email-relay-v2.0.0...cloudflare-email-relay-v2.0.1) (2026-11-22)


### Bug Fixes

* **test:** add canBeForwarded to the integration mock message ([#55](https://github.com/Avunu/cloudflare-email-relay/issues/55)) ([1854771](https://github.com/Avunu/cloudflare-email-relay/commit/1854771f7bc1f85025ebaa2a3fc784b510115f76))

## [2.0.0](https://github.com/Avunu/cloudflare-email-relay/compare/cloudflare-email-relay-v1.1.0...cloudflare-email-relay-v2.0.0) (2026-09-16)


### ⚠ BREAKING CHANGES

* the package has no default export — build the handler with createRelay({ tenants }) and re-export its InboxQueue; the ODOO_* and tunable env vars are gone; delivery headers are X-Email-Relay-*; ops routes moved under /tenants/:slug.
* the package is renamed; the fleet pins the new name.

### Features

* implement worker scaffolding ([ce6f4d9](https://github.com/Avunu/cloudflare-email-relay/commit/ce6f4d968ff4512cce2cfaf51908418f7b617352))
* multi-tenant relay with one Durable Object per tenant ([cae5f84](https://github.com/Avunu/cloudflare-email-relay/commit/cae5f84a367a9c84bf033255ecc0918d7890edb3))
* **worker:** signing, RFC 5322 envelope headers, backoff and utility primitives ([fa12f07](https://github.com/Avunu/cloudflare-email-relay/commit/fa12f07cbdf28faebab5ceef59dd299e3cb72aa7))


### Bug Fixes

* **worker:** retain vitest 4 ([0982f29](https://github.com/Avunu/cloudflare-email-relay/commit/0982f2974765dc49f9cd74a8cb4e06504e584e48))


### Miscellaneous Chores

* move to Avunu/cloudflare-email-relay as @avunu/cloudflare-email-relay ([12dfde3](https://github.com/Avunu/cloudflare-email-relay/commit/12dfde30f2cc7a8c2a6d1599e79e4d32f7b8b044))

## [1.1.0](https://github.com/Avunu/odoo-cloudflare-email/compare/mail-cloudflare-worker-v1.0.0...mail-cloudflare-worker-v1.1.0) (2026-09-15)


### Features

* bidirectional Cloudflare email transport (mail_cloudflare + Email Worker) ([fcfa010](https://github.com/Avunu/odoo-cloudflare-email/commit/fcfa01061ac7d952ed3f1a5eb3959739828db36e))
* implement worker scaffolding ([c0d50de](https://github.com/Avunu/odoo-cloudflare-email/commit/c0d50de111e947e56eb13b06c32d6adcaea2b4a4))
* **worker:** signing, RFC 5322 envelope headers, backoff and utility primitives ([e99355a](https://github.com/Avunu/odoo-cloudflare-email/commit/e99355a4444111dc875eb69d0650ed27af0488cc))

## Changelog
