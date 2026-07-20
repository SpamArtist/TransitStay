# TransitStay

TransitStay helps housing seekers judge accommodation locations by seeing the
public-transit network in the context of a property search.

This repository currently contains the TransitStay Core walking skeleton from
GitHub issue #15. It proves a manually installable WXT extension, a
browser-neutral Manifest V3 background entrypoint, an isolated content-script
boundary, a persistent Transit Overlay panel, optional exact-origin access, and
failure-safe teardown. It deliberately contains no production transit data.

## Prerequisites

- Node.js 22 or newer
- npm
- Google Chrome Stable on desktop for manual validation

The extension and build scripts contain no operating-system-specific behavior.

## Build

Install the pinned dependencies and build the Chrome extension:

```bash
npm install
npm run build
```

The manually loadable extension is written to `.output/chrome-mv3`.

To produce the distributable archive, run:

```bash
npm run zip
```

## Load unpacked in Chrome Stable

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose the generated `.output/chrome-mv3` directory.

The install requests only the `scripting` capability. Access to the fictional
fixture is not granted at install time.

## Exercise the fictional fixture

Start the wholly fictional property-map fixture:

```bash
node tests/fixtures/serve.mjs
```

Open <http://127.0.0.1:47831> in Chrome, select the TransitStay toolbar icon,
and choose **Enable on fictional fixture**. Chrome asks for access to exactly
`http://127.0.0.1:47831/*`. After approval, the persistent Transit Overlay
panel appears without changing the fixture's map or controls.

This alpha fixture uses wholly fictional Transit Lines and stops. The panel can
filter the fictional catalogue by Transit Mode and explicitly select up to four
Transit Lines for display. It contains no production coordinates, portal data,
analytics, or network retrieval.

## Disable or remove

Choose **Disable on fictional fixture** in the extension popup to remove the
Transit Overlay and revoke the optional fixture permission. The host controls
continue working before, during, and after teardown.

To disable or remove the extension itself:

1. Open `chrome://extensions`.
2. Find TransitStay.
3. Turn its toggle off, or select **Remove** and confirm.

All state in this slice is volatile. Disabling, removing, reloading, closing,
or navigating away from the fixture removes extension-owned state and leaves
the host page functional.

## Verify

Run typechecking and the automated smoke suite:

```bash
npm run typecheck
npm test
```

The smoke suite builds the unpacked extension, launches Playwright's
extension-capable Chromium, and verifies packaging, activation, host
non-interference, teardown, failure isolation, and the public governance
baseline. Playwright pre-grants the already-declared exact fixture origin in
its disposable browser profile because browser-chrome permission prompts are
outside page automation; the production popup still performs the real
optional-permission request.

## Architecture boundary

- `entrypoints/background.ts` owns activation and teardown through WXT's
  browser-neutral `browser` API.
- `entrypoints/transit-overlay.ts` is a bundled script injected into the
  browser's isolated world only after optional origin access is granted.
- The content boundary validates the fictional mount before creating a single
  extension-owned shadow root. It removes that root on explicit teardown,
  mount loss, page exit, or extension-context disconnection.
- The fixture uses a wholly fictional coordinate space and contains no real or
  transformed property or transit information.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the public/private boundary and DCO
sign-off process.

## Licence

TransitStay Core is licensed under the [Mozilla Public License 2.0](LICENSE).
`TransitStay` is a working name; no trademark rights are granted by the
software licence.
