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

**Transit Selection**:
The renter's chosen Transit Modes and Transit Lines. Modes filter which lines are available, explicitly selected lines control what is displayed, and the selection persists while the map viewport changes.
_Avoid_: Layer settings, active filters

**Transit Feature**:
A route or stop displayed by the Transit Overlay for a selected Transit Line. Transit Features are visual context, not interactive map objects, in the alpha.
_Avoid_: Map marker, point of interest

**Transit Accessibility Analysis**:
A calculation that scores, ranks, or estimates journey times for accommodation listings. It is distinct from visually inspecting the Transit Overlay.
_Avoid_: Transit Overlay

**TransitStay Core**:
The permanently open foundation of TransitStay on which free and premium offerings may be built.
_Avoid_: Free version, community edition

**Property Map State**:
The current map bounds, zoom level, and property-marker positions needed to align the Transit Overlay. It exists only while the associated property-search page is active and excludes listing content, account data, and user input.
_Avoid_: Property data, search history, browsing history

**Persistent Transit Cache**:
Portal-neutral, locally retained public-transit data indexed by generic geographic regions and reusable across browsing sessions and supported property websites. It excludes portal-specific identifiers, property data, search URLs, and explicit records of when or in what order regions were viewed.
_Avoid_: Portal cache, location history, browsing history
