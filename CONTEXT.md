# TransitStay

TransitStay helps housing seekers judge accommodation locations by seeing the public-transit network in the context of a property search.

## Language

**Transit Overlay**:
An interactive map layer that shows selected transit routes and stops in the same browser tab and visible map pane as accommodation-listing information.
_Avoid_: Public transport layer, transit score, separate transit map

**Transit Mode**:
A category of public transit. The Munich pilot includes scheduled bus, tram, U-Bahn, S-Bahn, regional rail, and long-distance intercity rail.
_Avoid_: Transit type, vehicle type

**Transit Line**:
A named or numbered passenger service whose route and stops can be selected for display.
_Avoid_: Track, road, route geometry

**Transit Line Identity**:
The nationally scoped identity of a real passenger service, shared across every Region Pack in which that service appears. It distinguishes unrelated services that reuse a public label by their operator or network and service corridor, and is independent of source-feed record identifiers, city boundaries, and region-specific geometry fragments. When a public label is ambiguous, its displayed name includes a corridor qualifier.
_Avoid_: Display-name identity, city line ID, raw route ID, duplicated regional line

**Transit Selection**:
The renter's chosen Transit Modes and Transit Lines. Modes filter which lines are available, explicitly selected lines control what is displayed, and the selection persists while the map viewport changes.
_Avoid_: Layer settings, active filters

**Alpha Selection Limit**:
At most four Transit Lines may be selected simultaneously. Attempting a fifth selection leaves the existing Transit Selection unchanged and explains that one line must first be deselected.
_Avoid_: Unlimited selection, silent selection replacement

**Transit Feature**:
A route or stop displayed by the Transit Overlay for a selected Transit Line. Transit Features are visual context, not interactive map objects, in the alpha.
_Avoid_: Map marker, point of interest

**Portal Non-Interference**:
The Transit Overlay does not alter property listings, markers, controls, navigation, or ordinary map interaction. An overlay failure affects only TransitStay and never blocks or degrades the underlying property search.
_Avoid_: Portal modification, property-map takeover, shared failure

**Transit Accessibility Analysis**:
A calculation that scores, ranks, or estimates journey times for accommodation listings. It is distinct from visually inspecting the Transit Overlay.
_Avoid_: Transit Overlay

**TransitStay Core**:
The permanently open foundation of TransitStay on which free and premium offerings may be built.
_Avoid_: Free version, community edition

**Alpha Completion Rule**:
The alpha is complete only when its required behavior, portal non-interference, and performance criteria pass. Elapsed implementation time is descriptive rather than a release constraint; the work may take fewer or more than five working days.
_Avoid_: Five-day deadline, one-week scope cut, timeboxed alpha

**Owner Acceptance**:
The project owner's manual verdict that the alpha works properly. Automated tests and implementation evidence inform this verdict but cannot grant or override it.
_Avoid_: Test-suite acceptance, implementer self-approval, automatic release

**Alpha Browser Target**:
Google Chrome Stable on desktop, without operating-system-specific behavior or support boundaries. Other Chromium browsers may work but are unverified; Firefox, Safari, mobile, and store-distributed builds are outside alpha acceptance.
_Avoid_: Windows build, macOS build, operating-system acceptance matrix

**Working Name**:
The temporary project identity “TransitStay,” used until a permanent Project Brand is chosen.
_Avoid_: Permanent name, Project Brand

**Primary Launch Promise**:
The renter-facing promise: “Stop switching between tabs to compare a home’s location with public transit. See properties, public transit lines, and stops together on one map.”
_Avoid_: City-specific positioning, property-portal-specific positioning, technical-project pitch

**Lead Launch Demo**:
A 20–30 second, redacted demonstration that opens with the frustration of switching between property and public-transit tabs, transitions to properties, public transit lines, and stops together on one map, proves line selection and viewport movement, and ends by inviting viewers to install the alpha and share feedback.
_Avoid_: Static screenshot, feature montage, unredacted property data

**Launch Funnels**:
Two distinct distribution paths: a renter-adoption funnel using permissioned housing communities plus Instagram, and a technical-evidence funnel using GitHub, LinkedIn, X, DEV, open-source communities, Show HN, and later Product Hunt. Reddit participates only through community-native posts where current rules permit an affiliated project.
_Avoid_: Identical cross-posting, prohibited promotional communities, unsolicited outreach

**Artifact-Triggered Cadence**:
A publishing rhythm driven by meaningful evidence: continuous GitHub updates; at most three distinct X build updates per week; one Lead Launch Demo Reel and one results carousel on Instagram; one LinkedIn post per substantial release; one tailored post per eligible Reddit community when the alpha is runnable; and isolated milestone posts on DEV, Show HN, and Product Hunt.
_Avoid_: Daily posting quota, repetitive cross-posting, recurring launch announcements

**Housing Seeker Tester**:
A non-technical person actively comparing homes who has installed and tried the alpha. Housing Seeker Testers use the low-friction feedback path; developers and contributors use GitHub.
_Avoid_: Social-media viewer, developer, contributor, person who has not tried the alpha

**Feedback Paths**:
Housing Seeker Testers use a short, privacy-minimal form; developers and contributors use GitHub Issues or Discussions; and non-testers are directed to installation instructions first. Anonymized findings become GitHub issues, and resulting fixes return through release notes and the original launch channels. Neither path uses analytics or accepts property-identifying information.
_Avoid_: Single developer-oriented feedback path, usage tracking, property URLs or addresses

**Alpha Landing Page**:
The primary renter-facing destination for the alpha. It presents the Primary Launch Promise and Lead Launch Demo, compatibility and limitations, installation and removal, privacy, Housing Seeker Tester feedback, the exact versioned download, and a route to the open-source repository.
_Avoid_: Mailing-list gate, generic link aggregator, analytics-enabled marketing site

**Launch Link Architecture**:
Social profiles and tester-recruitment posts lead to the Alpha Landing Page; its download action leads to the exact versioned GitHub release; build-in-public posts lead to the specific GitHub evidence they discuss; and career profiles feature both the landing page and repository.
_Avoid_: Unversioned download, homepage link on every post, evidence without a source

**Earned Discovery**:
Search visibility built through a single canonical, crawlable, accessible, performant Alpha Landing Page and genuine references from the repository, releases, social profiles, technical writing, permissioned housing communities, open-source communities, and editorial or partner coverage. Search metadata and structured data must describe visible, truthful content.
_Avoid_: Purchased links, automated placement, large-scale link exchanges, repetitive promotional backlinks, invented reviews

**Property Map State**:
The current map bounds, zoom level, and property-marker positions needed to align the Transit Overlay. It exists only while the associated property-search page is active and excludes listing content, account data, and user input.
_Avoid_: Property data, search history, browsing history

**Alpha Privacy Floor**:
Property-search data never leaves the user's device. This boundary remains mandatory even when other alpha privacy controls are adjusted to achieve correct behavior or performance.
_Avoid_: Telemetry exception, diagnostic upload, property-data reporting

**Alpha Integrity Floor**:
Malformed, oversized, corrupt, or structurally incompatible transit data is rejected rather than rendered. Stronger authenticity and provenance controls are separate safeguards and may be adjusted without weakening this validation floor.
_Avoid_: Best-effort rendering, permissive parsing, invalid-data fallback

**Safeguard Exception**:
An owner-approved replacement for a specific alpha integrity, privacy, or safety control. The implementer cannot create one unilaterally; approval identifies the control being weakened and the exact replacement boundary.
_Avoid_: Silent weakening, implementation discretion, blanket waiver

**Retrieval Window**:
The map's current viewport plus a one-tile ring on every side. It is the only region for which TransitStay may fetch or refresh transit data during normal use.
_Avoid_: Visible viewport, prefetch area

**Persistent Transit Cache**:
Portal-neutral, locally retained public-transit data indexed by generic geographic regions and reusable across browsing sessions and supported property websites. It excludes portal-specific identifiers, property data, search URLs, and explicit records of when or in what order regions were viewed.
_Avoid_: Portal cache, location history, browsing history

**Region Pack**:
A versioned, portal-neutral transit dataset covering a geographic service region. Region Packs share national Transit Line Identities and include only the region-specific stops and geometry needed to display those lines locally.
_Avoid_: City-specific Transit Line, portal pack, duplicated national service

**Signed Region Pack Manifest**:
Canonical JSON describing one Region Pack's compatibility range, keyId, file paths, declared byte sizes, SHA-256 hashes, byte limits, and ECDSA P-256/SHA-256 signature. The signature covers the canonical manifest without the signature field.
_Avoid_: Unsigned catalogue, mutable manifest, best-effort integrity check

**Region Pack Atomic Activation**:
The background service worker makes a Region Pack visible only after manifest compatibility, signature, hashes, byte sizes, JSON schemas, MVT 2.1 route and stop layers, and decoded feature schemas all pass, then commits the decoded active pack in one IndexedDB transaction.
_Avoid_: Partial activation, content-script verification, progressive rendering of untrusted pack files

**Release-Current Region Pack**:
A Region Pack whose transit sources were retrieved no more than seven days before release, cover the release date and at least the following 30 days, and whose OpenStreetMap geometry was retrieved no more than 30 days before release. Its source versions and generation date are visible to the user.
_Avoid_: Latest data, recent pack, undated pack

**Munich Alpha Region**:
The geodesic area within 80 kilometres of the Mariensäule at Marienplatz, using WGS84 coordinates 48.137231° N, 11.575509° E as the canonical center. Transit Features are rendered only within this boundary; intersecting Transit Lines retain their full identity and catalogue entry.
_Avoid_: Munich administrative boundary, MVV tariff boundary, map-dependent center

**Munich Alpha Coverage**:
Every currently scheduled bus, tram, U-Bahn, S-Bahn, regional-rail, and long-distance intercity Transit Line with at least one passenger stop in the Munich Alpha Region, including its stops and route geometry inside that region.
_Avoid_: Representative lines, curated subset, mode sample
