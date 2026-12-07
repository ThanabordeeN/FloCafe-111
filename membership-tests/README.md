# Verify the LINE membership page

Run the dependency-free contract check from the repo root:

```sh
node --test membership-tests/contract.test.mjs
```

To test the mobile browser flow, install the frontend dependencies and Chromium
through this repo's Playwright install. Then run:

```sh
node --test membership-tests/browser.test.mjs
```

Set `CHROMIUM_PATH` only when using a system Chromium executable. This test
starts a disposable loopback server and substitutes a fake LIFF SDK and member
API. It does not contact LINE, connect to a store, claim real points, or spend
any money.

For real-device acceptance, set the public LIFF ID in
`membership-web/config.js`. Configure the member HTTPS origin as the LIFF
endpoint with the `openid` scope, not the POS or admin endpoint. Serve the
static page and `/v1/membership/*` on that same HTTPS origin. Do not put a channel
secret, real user token, or real receipt identifier into the repository. See
[LINE’s LIFF reference](https://developers.line.biz/en/reference/liff/) for SDK
configuration.

On a staging merchant, scan a synthetic receipt on both the LINE app and an
external mobile browser. Verify that login preserves the pending receipt, a
network failure does not display a points award, a repeated claim does not
credit again, and a redemption code leaves the balance unchanged until staff
confirm it. Open an expired receipt and try linking an existing staging member
as well as enrolling a new one. No production LINE deployment is part of these
tests.
