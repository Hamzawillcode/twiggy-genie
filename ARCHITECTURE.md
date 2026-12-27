# Twiggy Genie architecture

The browser and outside assistants share one TypeScript application and one PostgreSQL database per environment. The database owns accounts, catalog, carts, previews, orders, and conversation state. The app binds only to loopback by default.

## Request paths

| Entry point | Authorization and execution |
| --- | --- |
| [Web app](web/app.js) | Obtains a guest token or logs in. The browser renders text, prices, and server views. It submits cart revisions and awaits the result of each write. |
| [HTTP routes](src/app.ts) | Validate origin, bearer identity, and request shape. REST endpoints and MCP use the same validated tool actions. |
| [Genie](src/genie.ts) | Acquires a short database lease for the user's conversation. Reads the live cart over an authenticated loopback MCP client. Keeps displayed IDs, active restrictions, and pending consent across turns. |
| [MCP adapter](src/mcp.ts) | Creates a fresh SDK transport per request. Validates arguments using strict schemas and returns structured output plus text. No client can supply another account's identity as a tool argument. |
| [Commerce](src/commerce.ts) | Applies [policy](src/policy.ts), locks the relevant rows, and writes transactional state. Both REST and MCP enforce identical safety checks. |

## Agentic RAG and MCP

1. **State.** A per-user lease on `genie_conversations` serializes turns. Its JSON state holds city, profile and cart versions, active restaurant, preferences, hard limits, displayed IDs and prices, previous offers, a bounded rolling `history` (last 8 redacted turn snippets), a pending action and the last order ID. `view_cart` and the authenticated profile refresh authoritative state each turn. Changed revisions invalidate selections and pending approvals; read-only turns preserve active shortlist choices.
2. **Intent.** [The hosted adapter](src/model.ts) requests a strictly typed category, optional dish topic and soft preference using the current message plus sanitized `recentTurns`, `activeTopic`, `activeLimits`, and `shortlist` context. [The command router](src/router.ts) recognizes explicit operations. Model labels can suggest a read path, refinement or clarification. They cannot supply IDs, change quantities, approve checkout or trigger a write. Explicit price/ETA bounds like "under 200" after a shortlist refine the prior topic without being misclassified as "cheaper than shown". Missing credentials, filtered sensitive input, invalid output and provider errors fall back to deterministic handling.
3. **Rewrite.** [The query module](src/query.ts) resolves follow-ups. “Something cheaper” compares against the prior first choice. “Add the cheapest one to my cart” compares displayed line totals, with ties resolved in display order. It rechecks availability, restrictions and price via `get_menu` before calling `add_to_cart` and `preview_order`. A new request replaces soft preferences. “Start over” clears conversation limits with an empty cart. Profile limits always apply.
4. **Filters.** [Restrictions](src/intent.ts) intersect profile, prior and newly parsed rules. The validated object contains `city`, `max_price` (rupees per serving from the remaining budget), `max_eta_mins`, `dietary`, `excluded_allergens`, `spice_level`, `cuisine` and `semantic_query`. Strict “under ₹300” becomes 29,999 paise. Filters cover recognized expressions and the catalog taxonomy. Free-form language remains fallible. Unknown recognized exclusions block food selection.
5. **Bounded retrieval.** Start with `search_restaurants` and `get_menu`. If unresolved, use [hybrid retrieval](rag/README.md) and recheck up to three concepts against live MCP results. A final pass may remove a soft cuisine or broad spicy preference, with explicit disclosure. Specific dishes, dessert requests, mild limits, diet, exclusions, price and ETA stay constrained. A pass can involve several MCP calls. An empty result asks for clarification. The worker reranks eligible IDs only. Rating, price, delivery time and meal-style heuristics influence the final order. Lightness and fullness are estimates from dish names. The index stores restaurant descriptions as untrusted metadata outside the embedding text.
6. **Grounded output.** At most three validated items reach a separate hosted call for a natural-language recommendation opening. The provider receives preference labels, dish names, paise, ETA and spice. Its output uses placeholders checked against a limited vocabulary. Genie inserts the matching dish and renders all prices, times, choices and transaction messages from verified data. This limits stylistic variety and prevents model-supplied prices or tool calls. `mode=model` indicates some model assistance. Only `hosted_response` indicates an accepted model opening.

`POST /api/chat` preserves JSON and supports `Accept: application/x-ndjson`. The web client receives `step` events during work, then validated `delta` lines and a final `done` result. An in-stream failure emits `error`. Output validation delays the first text delta until the recommendation is ready. Raw model tokens are never forwarded. The client refreshes the cart after the turn. The eight authenticated Streamable HTTP tools retain their names and schemas.

## Why the server owns checkout

1. A cart edit locks the owning user and validates the requested revision, restaurant, dish IDs, quantities, profile restrictions, and final amount. The server invalidates earlier previews. Removing a line remains possible after a restriction changes.
2. A preview reads current catalog prices and availability. It stores a five-minute quote bound to that user, cart revision, full line details, destination, and profile revision.
3. Genie requires an affirmative later user turn. Conditional replies and edits cannot authorize placement. Above ₹2,000, the initial quote cannot be placed. A second acknowledged preview must reference the still-valid first quote. The web checkout displays a separate confirmation.
4. Placement compares the fresh snapshot with the quoted state, consumes the ready preview once, inserts the order, and clears the cart in one transaction. A unique constraint on the preview prevents two orders. An optional idempotency key lets a caller recover the same order after a lost response.
5. Tracking derives progress from stored timestamps. Acceptance starts at 15 seconds, preparation at 90, delivery transit at 180, and simulated delivery at 300. A conditional database update enforces the cancellation cutoff. Cancelled orders stay cancelled after restart.

A bearer client can invoke tools programmatically. The preview sequence establishes a valid quote and an extra high-value step. It cannot independently prove that an external human saw a confirmation screen.

## Pricing, estimates, and safety

The seed stores rupees. The migration converts them to integer paise. The quoted price is the sum of the item lines. No speculative fees or taxes are added. The user profile cap is inclusive. A request for an amount "under" a given value is strict. We estimate travel from coordinates at 20 km/h and add the longest preparation time. City-only profiles use the mean restaurant coordinates for simulation. The seed's availability flag controls closure.

### Delivery location architecture

The browser never asks users for raw latitude/longitude fields or a separate city dropdown. Clicking the header location button opens a single **"Enter your delivery location"** search input with a dropdown anchored directly below it containing **"Use my current location"** and live area/city suggestions (`src/locations.ts`).

- **Search (`GET /api/locations?q=...`).** Matches against the six supported cities and curated locality presets whose coordinates lie strictly inside each city's seeded restaurant bounding box. No raw coordinates are sent in suggestion payloads, and no third-party geocoding API is called at runtime (preserving `connectSrc: ["'self'"]`).
- **Resolve (`POST /api/location/resolve`).** Accepts either `{ location_id }` (looked up server-side to area coordinates or the city's database restaurant centroid) or `{ lat, lng }` from the browser Geolocation API (**"Use my current location"**). GPS coordinates snap via Haversine distance (`src/policy.ts`) to the nearest supported city within `50 km` (otherwise returning `422 LOCATION_OUT_OF_SERVICE_AREA`), label with the nearest locality within `4 km` or `"Current location"`, and persist through `modifyProfile()`.
- **Programmatic override.** `PATCH /api/profile` continues to accept `{ city, address?, lat?, lng? }` for REST/eval callers; changing `city` without coordinates resets to that city's mean restaurant coordinates.

Search and menu responses omit merchant descriptions. The optional generator receives untrusted dish labels as data, with no tool access. The backend checks structured diet and allergen data independently, including egg tags on nonvegetarian dishes. Unknown safety metadata blocks eligibility. Menu tags cannot guarantee against cross-contact.

## Render runtime

One Docker service serves the UI, Commerce API and authenticated MCP endpoint. A private Postgres connection keeps the catalog, per-user data and checkout state across service restarts. The image builds 92 vectors for 46 concepts from the same seed as the migration. The int8 ONNX BGE encoder runs locally for retrieval to fit free-tier memory. Gemini is the only chat model in this deployment. Changing the catalog requires rebuilding the index and updating the database together.

The Docker entrypoint runs the migration before Node starts. The app checks request hosts and origins against Render's external URL and local loopback addresses. On Render only, Express trusts the nearest proxy hop for IP rate limits. Reassess the hop count if the ingress changes. Gemini also has a process-wide request budget. A restart resets that budget, so it cannot enforce an account-level spend limit.

## Verification and limits

The [tests](tests) exercise the real database, the HTTP API, all eight tools with an SDK client, and multi-turn Genie. The [evaluation runner](eval/run.ts) keeps original requests and expected outcomes separate and reads orders back after each attempt. The [local report](evidence/local-intents.json) records exact task outcomes and limitations. The [decision log](decisions.tsv) records experiments, including initial setup failures.

The original task-specific brief remains unavailable. [The local contract](contracts/platform.md) records inferred fields, wire units, and confirmation behavior for comparison with the organizer's brief. The platform has no payment processor or courier integration. Live Gemini inference was verified locally and on Render. The [public API check](evidence/render-live.json) also exercised authenticated MCP tools. Desktop MCP applications remain unverified.
