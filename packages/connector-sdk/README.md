# @cherry-wms/connector-sdk

Zero-dependency TypeScript SDK for extending **Cherry WMS** with e-commerce channel connectors and regional last-mile carrier adapters.

## Built-in Connectors

### E-Commerce Channels (`ChannelConnector`)
- **`AMAZON_SP_API`** — Amazon Selling Partner API (FBM order pull, fulfillment tracking push, inventory sync, and **FBA Inbound** shipment plans).
- **`TIKTOK_SHOP`** — TikTok Shop Open API (semi-managed 48h SLA order sync, tracking push, inventory sync, HMAC-SHA256 webhook verification).
- **`TEMU`** — Temu Semi-Managed Open API (order pull with SLA deadline, fulfillment confirmation, stock sync).
- **`WOOCOMMERCE`** — WooCommerce REST API v3 (order pull, fulfillment order note/status push, product stock sync, base64 HMAC-SHA256 webhook verification).

### Regional Last-Mile Carriers (`CarrierConnector`)
- **`UNIUNI`** — UniUni (US & Canada regional last-mile economy / express, USD/CAD).
- **`GOFO`** — GoFo Express (US regional e-commerce & semi-managed last-mile, USD).
- **`AUSTRALIA_POST`** — Australia Post eParcel / StarTrack (Parcel Post & Express Post, AUD).
- **`ROYAL_MAIL`** — Royal Mail Click & Drop (Tracked 48 & Tracked 24, GBP).

## Sandbox vs. Live Mode

Every connector ships with both:
1. **Deterministic Sandbox Mode** — activated automatically when `sandbox: true` or the API credential starts with `sandbox:` (e.g., `sandbox:demo-token`). Safe for CI, local evaluation, and offline demos.
2. **SSRF-Protected Live HTTPS Mode** — validates all outbound URLs via `assertSafeExternalUrl()` (blocks `http://`, localhost, RFC1918 private ranges, and cloud metadata endpoints) and enforces request timeouts.

## Contributing a New Connector

1. Implement `ChannelConnector` or `CarrierConnector` from `src/types.ts`.
2. Register your adapter in `src/registry.ts` inside `createDefaultConnectorRegistry()`.
3. Add deterministic sandbox + live-URL SSRF tests in `test/connector-sdk.test.mjs`.
4. Run `npm test` and `npm run sync:backend` to keep `wms-backend/src/connector-sdk/` in parity.
