// PROTOTYPE — deliberately direct, in-memory, and disposable.
const variants = {
  A: "Control panel",
  B: "Map toolbar",
  C: "Mode rail",
};

const modeMeta = {
  ubahn: { label: "U-Bahn", short: "U", color: "var(--mode-ubahn)" },
  sbahn: { label: "S-Bahn", short: "S", color: "var(--mode-sbahn)" },
  tram: { label: "Tram", short: "Tram", color: "var(--mode-tram)" },
  bus: { label: "Bus", short: "Bus", color: "var(--mode-bus)" },
  regional: { label: "Regional", short: "RE", color: "var(--mode-regional)" },
  intercity: { label: "Intercity", short: "ICE", color: "var(--mode-intercity)" },
};

const lineMeta = {
  u3: { label: "U3", mode: "ubahn", detail: "Moosach–Fürstenried West" },
  s8: { label: "S8", mode: "sbahn", detail: "Airport–Herrsching" },
  "19": { label: "19", mode: "tram", detail: "Berg am Laim–Pasing" },
  "58": { label: "58", mode: "bus", detail: "Hauptbahnhof–Silberhornstraße" },
  re1: { label: "RE 1", mode: "regional", detail: "Munich–Nuremberg" },
  ice: { label: "ICE", mode: "intercity", detail: "Long-distance services" },
};

const state = {
  variant: new URLSearchParams(location.search).get("variant")?.toUpperCase() || "A",
  selectedModes: new Set(["ubahn", "sbahn", "tram"]),
  selectedLines: new Set(["u3", "s8"]),
  activeFeature: null,
  viewport: 1,
  loading: false,
  linesOpen: true,
};

if (!variants[state.variant]) state.variant = "A";

const app = document.querySelector("#app");

function listingRows() {
  return [
    ["€1,690", "2 rooms · 61 m²", "Maxvorstadt"],
    ["€1,420", "2 rooms · 54 m²", "Haidhausen"],
    ["€1,980", "3 rooms · 76 m²", "Sendling"],
    ["€1,310", "1.5 rooms · 42 m²", "Neuhausen"],
  ]
    .map(
      ([price, detail, district], index) => `
        <article class="property-row">
          <div class="property-photo" style="filter:hue-rotate(${index * 13}deg)"></div>
          <div>
            <div class="property-price">${price} warm</div>
            <div class="property-detail">${detail}<br>${district}, München</div>
          </div>
        </article>`,
    )
    .join("");
}

function hostShell() {
  return `
    <header class="host-header">
      <div class="host-brand">ImmobilienScout24</div>
      <div class="host-search">München · Apartments to rent</div>
      <div class="host-meta">263 results · Map view</div>
    </header>
    <main class="workspace">
      <aside class="listings">
        <div class="listings-kicker">Apartment rental</div>
        <h1>Homes in Munich</h1>
        <p class="listings-subtitle">Sorted by relevance</p>
        ${listingRows()}
      </aside>
      ${mapMarkup()}
    </main>`;
}

function mapMarkup() {
  return `
    <section class="map" aria-label="Property and Transit Overlay map">
      <span class="map-label city" style="left:44%;top:45%">München</span>
      <span class="map-label" style="left:16%;top:18%">Neuhausen</span>
      <span class="map-label" style="left:67%;top:25%">Haidhausen</span>
      <span class="map-label" style="left:39%;top:74%">Sendling</span>
      <svg class="transit-lines" viewBox="0 0 1000 700" preserveAspectRatio="none" aria-hidden="true">
        <path data-line="u3" class="route route-u3" d="M -20 70 C 160 130, 270 245, 405 340 S 700 520, 1030 590" />
        <path data-line="s8" class="route route-s8" d="M 80 730 C 260 540, 340 425, 520 340 S 760 180, 1020 25" />
        <path data-line="19" class="route route-19" d="M -20 430 C 210 410, 325 372, 520 350 S 780 315, 1040 270" />
        <path data-line="58" class="route route-58" d="M 360 -20 C 390 145, 505 235, 535 350 S 555 560, 610 730" />
        <path data-line="re1" class="route route-re1" d="M -30 620 C 225 510, 410 315, 525 260 S 820 95, 1030 80" />
        <path data-line="ice" class="route route-ice" d="M 180 730 C 335 520, 410 400, 495 290 S 610 100, 685 -30" />
      </svg>
      ${stopsMarkup()}
      <button class="property-marker" style="left:29%;top:25%">€1,690</button>
      <button class="property-marker" style="left:57%;top:34%">€1,420</button>
      <button class="property-marker" style="left:42%;top:62%">€1,980</button>
      <button class="property-marker" style="left:72%;top:68%">€1,310</button>
      <div class="map-feedback"><span class="spinner"></span><span>Loading transit for this area…</span></div>
      <div class="feature-layer"></div>
      ${controlsForVariant()}
      <div class="map-controls">
        <button class="map-control" data-action="zoom" aria-label="Zoom in">+</button>
        <button class="map-control" data-action="pan" aria-label="Pan map">↗</button>
      </div>
    </section>`;
}

function stopsMarkup() {
  const stops = [
    ["u3", "Universität", "U3 · 2 min walk", 34, 31],
    ["u3", "Marienplatz", "U3 / S8 · central interchange", 49, 48],
    ["u3", "Implerstraße", "U3 · 5 min walk", 61, 62],
    ["s8", "Ostbahnhof", "S8 · 4 min walk", 68, 30],
    ["s8", "Isartor", "S8 · 6 min walk", 56, 41],
    ["19", "Maxmonument", "Tram 19 · street-level stop", 74, 50],
    ["58", "Goetheplatz", "Bus 58 · street-level stop", 52, 60],
    ["re1", "Hauptbahnhof", "RE 1 · regional rail", 38, 43],
    ["ice", "Hauptbahnhof", "ICE · long-distance rail", 39, 44],
  ];

  return stops
    .map(
      ([line, name, detail, left, top]) =>
        `<button class="stop" data-line="${line}" data-name="${name}" data-detail="${detail}" style="left:${left}%;top:${top}%;color:${modeMeta[lineMeta[line].mode].color}" aria-label="${name}, ${detail}"></button>`,
    )
    .join("");
}

function controlsForVariant() {
  if (state.variant === "A") return variantA();
  if (state.variant === "B") return variantB();
  return variantC();
}

function modeButton(id, className = "mode-button") {
  const mode = modeMeta[id];
  return `
    <button class="${className}" data-mode="${id}" style="color:${mode.color}">
      <span class="mode-dot"></span>
      <span>${mode.label}</span>
    </button>`;
}

function lineButton(id, className = "line-button") {
  const line = lineMeta[id];
  const mode = modeMeta[line.mode];
  return `
    <button class="${className}" data-line-toggle="${id}" style="color:${mode.color}">
      <span class="line-swatch"></span>
      <span>${line.label}</span>
      ${className === "line-button" ? `<span>${line.detail}</span>` : ""}
    </button>`;
}

function visibleLineIds() {
  return Object.keys(lineMeta).filter((id) => state.selectedModes.has(lineMeta[id].mode));
}

function variantA() {
  return `
    <aside class="variant-a-panel">
      <h2 class="control-title">Transit Overlay</h2>
      <p class="control-hint">Choose modes, then keep only the lines you want on the property map.</p>
      <div class="mode-list">${Object.keys(modeMeta).map((id) => modeButton(id)).join("")}</div>
      <div class="line-heading">Lines in this area</div>
      <div class="line-list">${visibleLineIds().map((id) => lineButton(id)).join("")}</div>
    </aside>`;
}

function variantB() {
  return `
    <div class="variant-b-toolbar">
      <div class="toolbar-brand">Transit</div>
      ${Object.keys(modeMeta)
        .slice(0, 4)
        .map(
          (id) =>
            `<button class="toolbar-button" data-mode="${id}">${modeMeta[id].label}</button>`,
        )
        .join("")}
      <button class="toolbar-button toolbar-more" data-action="toggle-lines">
        ${state.selectedLines.size} lines shown
      </button>
    </div>
    ${
      state.linesOpen
        ? `<aside class="variant-b-popover">
            <h2 class="control-title">Lines in this area</h2>
            <p class="control-hint">Selections stay active as you move around the map.</p>
            <div class="line-list">${visibleLineIds().map((id) => lineButton(id)).join("")}</div>
          </aside>`
        : ""
    }`;
}

function variantC() {
  return `
    <div class="variant-c-rail" aria-label="Transit Modes">
      ${Object.keys(modeMeta)
        .map(
          (id) =>
            `<button class="minimal-mode" data-mode="${id}" title="${modeMeta[id].label}" style="color:${modeMeta[id].color}">${modeMeta[id].short}</button>`,
        )
        .join("")}
    </div>
    <aside class="variant-c-sheet">
      <div class="sheet-copy">
        <strong>Lines in view</strong>
        <span>Tap to show or hide</span>
      </div>
      <div class="sheet-lines">${visibleLineIds()
        .map((id) => lineButton(id, "sheet-trigger"))
        .join("")}</div>
    </aside>`;
}

function switcher() {
  return `
    <div class="prototype-switcher" aria-label="Prototype variants">
      <button class="switcher-arrow" data-variant-direction="-1" aria-label="Previous variant">←</button>
      <div class="switcher-label">${state.variant} — ${variants[state.variant]}</div>
      <button class="switcher-arrow" data-variant-direction="1" aria-label="Next variant">→</button>
    </div>`;
}

function stateReadout() {
  return `
    <div class="state-readout">
      <div><b>variant</b> ${state.variant}</div>
      <div><b>modes</b> ${[...state.selectedModes].join(", ") || "none"}</div>
      <div><b>lines</b> ${[...state.selectedLines].join(", ") || "none"}</div>
      <div><b>viewport</b> ${state.viewport} · ${state.loading ? "loading" : "ready"}</div>
      <div><b>feature</b> ${state.activeFeature?.name || "none"}</div>
    </div>`;
}

function render() {
  app.innerHTML = `
    <div class="prototype">
      ${hostShell()}
      ${switcher()}
      ${stateReadout()}
    </div>`;
  syncSelectionClasses();
  syncMapFeatures();
  bindEvents();
}

function syncSelectionClasses() {
  document.querySelectorAll("[data-mode]").forEach((button) => {
    button.classList.toggle("selected", state.selectedModes.has(button.dataset.mode));
  });
  document.querySelectorAll("[data-line-toggle]").forEach((button) => {
    button.classList.toggle("selected", state.selectedLines.has(button.dataset.lineToggle));
  });
}

function syncMapFeatures() {
  document.querySelectorAll(".route").forEach((route) => {
    const line = route.dataset.line;
    route.classList.toggle("visible", state.selectedLines.has(line));
    route.classList.toggle("active", state.activeFeature?.line === line);
  });

  document.querySelectorAll(".stop").forEach((stop) => {
    const visible = state.selectedLines.has(stop.dataset.line);
    stop.classList.toggle("visible", visible);
    stop.classList.toggle("active", state.activeFeature?.name === stop.dataset.name);
  });
}

function bindEvents() {
  document.querySelectorAll("[data-mode]").forEach((button) => {
    button.addEventListener("click", () => toggleMode(button.dataset.mode));
  });
  document.querySelectorAll("[data-line-toggle]").forEach((button) => {
    button.addEventListener("click", () => toggleLine(button.dataset.lineToggle));
  });
  document.querySelectorAll("[data-variant-direction]").forEach((button) => {
    button.addEventListener("click", () => cycleVariant(Number(button.dataset.variantDirection)));
  });
  document.querySelectorAll(".stop").forEach((button) => {
    button.addEventListener("click", () => inspectStop(button));
  });
  document.querySelectorAll('[data-action="pan"], [data-action="zoom"]').forEach((button) => {
    button.addEventListener("click", refreshViewport);
  });
  document.querySelector('[data-action="toggle-lines"]')?.addEventListener("click", () => {
    state.linesOpen = !state.linesOpen;
    render();
  });
}

function toggleMode(mode) {
  if (state.selectedModes.has(mode)) {
    state.selectedModes.delete(mode);
    Object.entries(lineMeta).forEach(([id, line]) => {
      if (line.mode === mode) state.selectedLines.delete(id);
    });
  } else {
    state.selectedModes.add(mode);
  }
  state.activeFeature = null;
  render();
}

function toggleLine(line) {
  if (state.selectedLines.has(line)) {
    state.selectedLines.delete(line);
  } else {
    state.selectedLines.add(line);
    state.selectedModes.add(lineMeta[line].mode);
  }
  state.activeFeature = null;
  render();
}

function inspectStop(button) {
  state.activeFeature = {
    name: button.dataset.name,
    detail: button.dataset.detail,
    line: button.dataset.line,
  };
  document.querySelector(".feature-layer").innerHTML = `
    <div class="feature-popover" style="left:calc(${button.style.left} + 16px);top:calc(${button.style.top} + 16px)">
      <strong>${state.activeFeature.name}</strong>
      <span>${state.activeFeature.detail}</span>
    </div>`;
  syncMapFeatures();
  document.querySelector(".state-readout").outerHTML = stateReadout();
}

function refreshViewport() {
  if (state.loading) return;
  state.loading = true;
  state.viewport += 1;
  state.activeFeature = null;
  document.querySelector(".map").classList.add("is-moving");
  document.querySelector(".map-feedback").classList.add("visible");
  document.querySelector(".state-readout").outerHTML = stateReadout();

  window.setTimeout(() => {
    state.loading = false;
    document.querySelector(".map").classList.remove("is-moving");
    document.querySelector(".map-feedback span:last-child").textContent =
      `${state.selectedLines.size + 2} selected-line features now in view`;
    document.querySelector(".map-feedback .spinner").remove();
    document.querySelector(".state-readout").outerHTML = stateReadout();
    window.setTimeout(() => {
      document.querySelector(".map-feedback")?.classList.remove("visible");
    }, 1100);
  }, 700);
}

function cycleVariant(direction) {
  const keys = Object.keys(variants);
  const next = (keys.indexOf(state.variant) + direction + keys.length) % keys.length;
  const url = new URL(location.href);
  url.searchParams.set("variant", keys[next]);
  history.replaceState({}, "", url);
  state.variant = keys[next];
  state.activeFeature = null;
  state.linesOpen = true;
  render();
}

window.addEventListener("keydown", (event) => {
  const tag = event.target.tagName;
  if (["INPUT", "TEXTAREA"].includes(tag) || event.target.isContentEditable) return;
  if (event.key === "ArrowLeft") cycleVariant(-1);
  if (event.key === "ArrowRight") cycleVariant(1);
});

render();
