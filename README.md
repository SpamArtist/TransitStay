# TransitStay

TransitStay helps housing seekers judge accommodation locations by seeing the
public-transit network in the context of a property search.

This repository currently contains the TransitStay Core walking skeleton. It
proves a manually installable WXT extension, a browser-neutral Manifest V3
background entrypoint, an isolated content-script boundary, a persistent Transit
Overlay panel, optional exact-origin access for the fictional fixture and
ImmobilienScout24, and failure-safe teardown. It deliberately contains no
production transit data.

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
`http://127.0.0.1:47831/*` and the exact Region Pack origin
`https://static.transitstay.test/*`. After approval, the persistent Transit
Overlay panel appears without changing the fixture's map or controls.

This alpha fixture uses wholly fictional Transit Lines and stops. The panel can
filter the fictional catalogue by Transit Mode and explicitly select up to four
Transit Lines for display. It contains no production coordinates, portal data,
analytics, or network retrieval.

The fixture installs one signed Region Pack from the deterministic static HTTPS
origin `https://static.transitstay.test/region-packs/fictional-northstar/v1/`.
Automated tests route that origin to `tests/fixtures/region-pack/`; production
runtime never ships the private signing key. All identifiers, corridors, and
coordinates in that pack are fictional and use a test-only 0-100 coordinate
space.

## Region Pack contract

Region Pack activation is fail-closed. The background service worker fetches
and verifies the manifest, catalogue, and MVT tiles before committing anything
to IndexedDB. One-time install verification may decode declared fictional tile
artifacts to prove schema, hash, size, and compatibility before atomic commit.
Normal activation reuses the verified default active pack without fetching or
decoding regional geometry. Viewport rendering then prepares only selected
Transit Lines for the active Retrieval Window.

- Manifest: canonical JSON, schema version `1`, at most 8192 bytes, signed over
  the canonical manifest without its `signature` field.
- Signature: `ECDSA-P256-SHA256`; `keyId` selects a bundled P-256 public key.
- Catalogue: JSON media type `application/vnd.transitstay.catalogue+json`,
  schema version `1`, at most 16384 bytes. Each Transit Line has `id`, `mode`,
  `label`, `corridor`, and `#rrggbb` `color`.
- Tiles: MVT 2.1 media type `application/vnd.mapbox-vector-tile`, at most 32768
  bytes each. `routes.mvt` contains a `routes` layer with LineString features
  keyed by `line_id`; `stops.mvt` contains a `stops` layer with Point features
  keyed by `line_id` and `stop_id`.
- Activation order: compatibility, signature, declared SHA-256 hashes, declared
  byte sizes, JSON schemas, MVT version, layer names, and feature schemas all
  pass before the IndexedDB transaction replaces the active pack.

## Exercise ImmobilienScout24 manually

Open a desktop ImmobilienScout24 search-results map tab on
<https://www.immobilienscout24.de>. Select the TransitStay toolbar icon and
choose **Enable on ImmobilienScout24**. Chrome asks for access to exactly
`https://www.immobilienscout24.de/*` and the exact Region Pack origin
`https://static.transitstay.test/*`; the extension does not request broad host
access at install time.

The live adapter runs in the isolated extension world. It derives a minimal
Property Map State from DOM geometry only: the visible map rectangle, stable
visible marker element positions, dimensions, and resize or interaction
lifecycle signals. The first settled marker frame becomes a local reference
plane; later frames must include at least two shared, non-coincident markers
whose positions support one uniform scale and translation. If that observable
evidence is missing or degenerate, TransitStay fails closed instead of
synthesizing bounds or zoom. It does not read listing text, addresses, account
data, user input, or retain a private portal JavaScript map object. No
main-world bridge is used in this slice. If the map shape, marker shape,
navigation, teardown, or the validated state contract changes, TransitStay
removes or clears only its own overlay state and leaves the portal usable.

Only fictional Transit Lines render in this build. The automated browser suite
uses a deterministic local ImmobilienScout24-shaped fixture because reliable
automation must not depend on portal availability, authentication, CAPTCHA, or
private renter data.

## Disable or remove

Choose **Disable on fictional fixture** or **Disable on ImmobilienScout24** in
the extension popup to remove the Transit Overlay and revoke the matching
optional permission. The host controls continue working before, during, and
after teardown.

To disable or remove the extension itself:

1. Open `chrome://extensions`.
2. Find TransitStay.
3. Turn its toggle off, or select **Remove** and confirm.

Overlay and Property Map State in this slice is volatile. The verified active
Region Pack is persistent in extension-owned IndexedDB until it is replaced or
the extension storage is cleared. Disabling, removing, reloading, closing, or
navigating away from the fixture removes extension-owned overlay state and
leaves the host page functional.

Persistent Transit Cache entries keep public, portal-neutral prepared transit
windows keyed by pack id, key id, version, selected Transit Line ids, and
generic tile coordinates. Entries do not persist exact write, refresh, access,
or visit timestamps. CLOCK eviction persists only bounded reference bits,
generic keys, byte count, quota, and cursor. Cache-hit age shown in the overlay
uses shared public pack freshness metadata, not per-viewport visit time; this
keeps age truthful at pack granularity while avoiding reconstruction of viewport
visit sequence.

## Verify

Run typechecking and the automated smoke suite:

```bash
npm run typecheck
npm test
```

The smoke suite builds the unpacked extension, launches Playwright's
extension-capable Chromium, and verifies packaging, activation, host
non-interference, teardown, failure isolation, and the public governance
baseline. Playwright pre-grants already-declared exact origins in its
disposable browser profile when browser-chrome permission prompts are outside
page automation; the production popup still performs the real
optional-permission request for the page origin and Region Pack origin.

## Architecture boundary

- `entrypoints/background.ts` owns activation, teardown, Region Pack fetch,
  signature verification, parsing, MVT decoding, and the atomic IndexedDB
  commit through WXT's browser-neutral `browser` API.
- `entrypoints/transit-overlay.ts` is a bundled script injected into the
  browser's isolated world only after optional exact-origin access is granted.
- The content boundary validates the fixture or live map mount before creating
  a single extension-owned shadow root. It removes that root on explicit
  teardown, mount loss, page exit, extension-context disconnection, or invalid
  Property Map State.
- The fixture uses a wholly fictional coordinate space and contains no real or
  transformed property or transit information.
- The live ImmobilienScout24 adapter keeps the boundary state-only and
  DOM-derived. A main-world bridge has not been proven necessary.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the public/private boundary and DCO
sign-off process.

## Licence

TransitStay Core is licensed under the [Mozilla Public License 2.0](LICENSE).
`TransitStay` is a working name; no trademark rights are granted by the
software licence.
