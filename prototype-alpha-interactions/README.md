# PROTOTYPE — Alpha interaction model

Three throwaway UI variants for answering:

> What minimal interaction model lets a renter select Transit Modes and Transit Lines, inspect routes and stops, retain property-map usability, and discover newly visible transit features after pan or zoom within the one-week alpha?

The variants are rendered on one standalone prototype route and switch with `?variant=A`, `?variant=B`, or `?variant=C`.

Run:

```bash
node .scratch/transit-overlay-strategy/prototype-alpha-interactions/serve.js
```

Then open <http://127.0.0.1:4179/?variant=A>.

This is deliberately throwaway code. It is not an extension implementation and performs no network requests or persistence.
