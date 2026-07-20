# Contributing to TransitStay Core

Thank you for contributing to TransitStay Core. The founding maintainer has
final authority, material decisions should be documented publicly, and the
governance model will be reviewed after two other sustained maintainers emerge.

Participation is governed by the [Contributor Covenant 2.1](CODE_OF_CONDUCT.md).

## Development

Install dependencies, typecheck, build, and run the smoke suite:

```bash
npm install
npm run typecheck
npm run build
npm test
```

Keep tests at observable boundaries. Browser smoke tests should verify what a
user or host page can observe, not WXT internals or private helper calls.

## Developer Certificate of Origin

All contributions require Developer Certificate of Origin 1.1 sign-off. By
adding a sign-off, you certify the terms in [DCO.txt](DCO.txt).

Use Git's sign-off flag:

```bash
git commit --signoff -m "Describe the change"
```

Each commit must include a trailer using your real name and an email address
you are entitled to use:

```text
Signed-off-by: Your Name <your.email@example.com>
```

Contributors retain copyright in their contributions. Contributions are
licensed under MPL-2.0.

## Public fixture boundary

Automated public tests and examples must use wholly fictional data in a
test-only fictional coordinate space.

Do not commit:

- real, transformed, obfuscated, sampled, or production transit data;
- real property, listing, portal-account, search, or marker information;
- private source-ingestion or identity-reconciliation logic;
- geometry repair, simplification, or production quality thresholds;
- production or intermediate datasets;
- Region Pack release operations, credentials, or signing keys;
- private pipeline metrics, diagnostics, or ambiguity decisions; or
- a synthetic production-load generator.

Production transit data, private pipeline implementation, signing keys, and
release credentials must stay private. A public change that needs any of this
material is out of scope for this repository and must stop for maintainer
direction.

Public TransitStay Core may include extension source, portal-neutral contracts,
runtime validators, public verification keys, decoding and rendering behavior,
and fixed fictional fixtures.

Public extension-runtime acceptance evidence may be committed when it is needed
to document alpha checkpoint decisions. Keep that evidence limited to observable
Core behavior, public fictional fixtures, threshold results, and owner-approved
limitations. Do not include hostnames, absolute local paths, process IDs,
command-line needles, profile directories, property data, private pipeline
metrics, ingestion diagnostics, reconciliation output, or signing material.

## Privacy and Portal Non-Interference

Property-search data must remain on-device and volatile. Do not add analytics,
telemetry, crash reporting, remote logging, diagnostic uploads, accounts, or a
backend service.

Use optional exact-origin permissions only. Do not add all-sites, history,
cookies, credentials, geolocation, downloads, clipboard, native application,
unrestricted network, or `unlimitedStorage` permissions.

A TransitStay failure may affect only the Transit Overlay. It must not block or
alter the host page, its controls, property markers, listings, filters, or
navigation.
