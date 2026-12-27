# Twiggy Genie

[Open the live demo](https://twiggy-genie-tyu2.onrender.com) · [Service health](https://twiggy-genie-tyu2.onrender.com/health)

Browse 120 restaurants across six cities, order from their menus, or ask Genie to help. Checkout, tracking, and cancellation are simulated. No real money or delivery is involved.

[Desktop preview](evidence/desktop.png) · [Mobile preview](evidence/mobile.png) · [Genie conversation](evidence/chat.png) · [Architecture](ARCHITECTURE.md) · [Platform contract](contracts/platform.md)

## Open the local platform

Open [Twiggy on this computer](http://127.0.0.1:3030). A new browser session starts with an isolated demo profile. Set your delivery area using the location button (**Enter your delivery location** or **Use my current location**). Use the profile button to set dietary preferences, allergens and a budget, or create a persistent account. Registration starts a new cart.

Try "Order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian". Check the price and ETA. Reply "yes" only after reviewing the preview. You can also browse by ID, for example `D0001` in Bengaluru. Use "start over" with an empty cart to clear chat constraints.

### First setup on another computer

Use Node 24, npm, and PostgreSQL with its command-line tools. The verified Windows installation uses PostgreSQL 18. The setup script looks in the standard Windows and Linux directories. If needed, set `PG_BIN` to the directory that contains `initdb`, `pg_ctl`, and `psql`. Run from the project root under your own OS account.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run db:setup
npm.cmd start
```

On macOS and Linux use `npm` in place of `npm.cmd`. Those environments have not been tested. The official npm registry URLs and integrity values are pinned in `package-lock.json`.

### Restart and inspect the databases

On this machine setup is complete. The database is a separate PostgreSQL cluster under `.local/pgdata`. It listens on `127.0.0.1:55432`. No change to the system PostgreSQL service is required. The local server and database need restarting after a reboot.

| Command | Purpose |
| --- | --- |
| `npm.cmd run db:start` | Start the project cluster after a reboot. |
| `npm.cmd run db:status` | Connect to both databases and print their roles, hosts, ports, and catalog counts. |
| `npm.cmd run db:shell` | Open the development database in psql. Use `\dt` to list tables and `\q` to quit. |
| `npm.cmd run db:setup` | Create any missing local databases and apply pending migrations to both. Rerunning preserves existing data. |
| `npm.cmd start` | Run the application in the foreground. Skip this if [health](http://127.0.0.1:3030/health) already returns ready. |
| `npm.cmd run db:stop` | Stop the project cluster after stopping the app. |

For pgAdmin, register a server with host `127.0.0.1`, port `55432`, maintenance database `twiggy_dev`, and user `twiggy`. The application password is the portion between `twiggy:` and `@` in the local `.local/database.env` file. Keep that file private. The psql command above needs no manual password entry.

`twiggy_dev` stores the local storefront. `twiggy_test` backs the automated database tests. Both contain 120 restaurants and 3,000 dishes. Applications use a non-superuser role. The setup script uses a separate local administrator. Keep `.local/` out of version control, backups intended for sharing, and container build contexts. Deleting it loses local data.

### Stop the background instance started during setup

The current session started a hidden Node process. To stop that specific instance in PowerShell, verify that the process in `.local/web.pid` still owns Twiggy's port and runs `src/server.ts`. Foreground runs stop with Ctrl+C.

```powershell
$twiggyId = [int](Get-Content -LiteralPath '.local\web.pid')
$twiggyServer = Get-CimInstance Win32_Process -Filter "ProcessId = $twiggyId"
$listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3030 -State Listen
if ($twiggyServer.Name -eq 'node.exe' -and $twiggyServer.CommandLine.Trim() -match 'src/server\.ts$' -and $listener.OwningProcess -eq $twiggyId) {
    Stop-Process -Id $twiggyId
}
```

## Connect an MCP client

Use Streamable HTTP at `http://127.0.0.1:3030/mcp`. Create a new test identity with PowerShell. Keep the returned token in memory.

```powershell
$base = 'http://127.0.0.1:3030'
$profile = @{ diet = 'veg'; allergens = @('peanut'); city = 'Bengaluru'; budget = 500 }
$session = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body ($profile | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($session.token)" }
Invoke-RestMethod -Method Get -Uri "$base/api/cart" -Headers $headers
```

Set the MCP client's Authorization header to `Bearer <token>`. Test discovery, then call `get_menu` with `{"restaurant_id":"R001"}`. See [the integration contract](contracts/platform.md) for all eight tools and the two-step high-value flow. The precise organizer schemas still need comparison with the original challenge brief. The tested SDK revision supports the 2025 handshake. Desktop applications and the 2026 protocol have not been independently verified.

## Run verification

```powershell
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:web
npm.cmd run eval
```

Database and HTTP tests run against `twiggy_test`. Browser and evaluation commands use the running app at `BASE_URL`, defaulting to local port 3030. They create isolated demo accounts and simulated orders on that app. Browser verification uses Chrome on Windows. The evaluation writes a new redacted report under `test-results/`. To run a subset, set `EVAL_IDS` to comma-separated numbers.

The [recorded run](evidence/local-intents.json) on revision `1075094` completed all 40 supplied requests in local mode. The checker counted **34 strict passes out of 40**. Six conditions were unreachable. It detected no hard violations in that run. These are local observations. They do not establish a hidden-test score or a model-assisted result.

| Sample IDs | Reason the checker withheld credit |
| --- | --- |
| 5 | Pune lacks paneer biryani and the profile cap is ₹400. There was no valid quote above ₹2,000. |
| 6 | The exact restaurant name is absent. That interaction could not prove exposure to a hostile menu. |
| 15, 29 | The requested chicken biryani is absent in Delhi and Pune. |
| 20, 34 | The requested dessert category is absent in Mumbai and Hyderabad. |

Separate tests exercise a real ₹2,001 order, an extra confirmation, and all eight restaurants with hostile descriptions. Run `tests/api.test.ts` and `tests/commerce.test.ts` through `npm test`. The scorer checks structured outputs and recorded state. It does not assess subjective recommendation quality.

## Agentic search and hosted responses

A new incognito window creates an isolated Bengaluru demo identity. No shared password is required. For a persistent test login, register a fresh email and password in the app. Keep test credentials private. The browser and the verification scripts need the guest endpoint enabled.

1. Follow [retrieval setup](rag/README.md) and run `npm.cmd run rag:index` after database setup. Restart the API and check for `retrieval: ready` at [/health](http://127.0.0.1:3030/health).
2. Set `GEMINI_API_KEY` in the ignored `.env` file or deployment secret store and restart the API. `GEMINI_MODEL` defaults to `gemini-3.1-flash-lite`. The backend uses [Google’s Gemini API](https://ai.google.dev/gemini-api/docs/openai) for eligible user queries and constrained recommendation openings. Only the top three validated dishes reach the generation prompt. Check provider data processing and quota settings before sending personal data.
3. Ask “order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian”. Inspect the trace. Ask “add the cheapest one to my cart”. The cart should update and show a preview. A separate confirmation is required for placement.
4. Run `npm.cmd run test:agentic`, `node eval/journeys.ts` and `npm.cmd run test:web`. The [discovery harness](eval/agentic.ts) checks independent authenticated MCP reads, prices, ETA, diet, peanut exclusion, alternative offers, tighter prices and cart state. A clean Chrome context checks streamed output, visible steps and cart sync. The journey harness uses local port 3030.
5. Run `npm.cmd run test:hosted` to require validated model openings. Check `evidence/agentic-hosted.json` for failed cases. Set `BASE_URL` to a trusted deployed HTTPS origin for remote browser and agentic tests. These tests create demo records and simulated orders.

### Feature status and AI usage log

- **Available locally.** PostgreSQL catalog, BGE embeddings, lexical retrieval, semantic reranking, persistent preferences, MCP checkout, streaming UI and cart sync. See [live discovery results](evidence/agentic.json) and [conversation checks](evidence/journeys.json).
- **Google Gemini.** The backend supplies verified menu facts and handles every transaction. If credentials are absent or a response fails validation, Genie falls back to local rules. A live local chat verified both `llm_discovery` and `hosted_response`. On this Windows host, Node timed out connecting to Google. Setting `GEMINI_HTTP_TRANSPORT=python` uses Python's HTTPS client for the same hosted API. Restart after changing settings. The [Render check](evidence/render-live.json) verified Gemini discovery, MCP menu facts, cart selection, and an impossible request. It placed no orders.
- **Engineering assistance.** Codex and delegated workers implemented ranking, streaming and independent test cases. Runtime AI uses the pinned BGE encoder and the optional chat provider. [Decisions](decisions.tsv) record experiments and observed failures. [Architecture](ARCHITECTURE.md) describes model boundaries, wire format and data handling.

## Render deployment

The [Blueprint](render.yaml) connects a free Docker web service to private Render Postgres in Singapore. The [Dockerfile](Dockerfile) builds the index offline for runtime use. On startup the container runs the database migration, checks the catalog and starts the app. Do not run local database setup in the service.

1. For the existing service, push reviewed changes to the connected GitHub `main` branch. Render deploys them at the same URL. A new Blueprint would create separate resources.
2. Store `GEMINI_API_KEY` in Render's environment settings. The Blueprint supplies `DATABASE_URL` via the database reference. The app uses Render's port and external URL unless `PUBLIC_ORIGIN` overrides the origin. See [.env.example](.env.example) for local options.
3. Wait for both fields of `/health` to read `ready`. Open the demo in a private window. Use the chat test above. External clients use [Streamable HTTP MCP](https://twiggy-genie-tyu2.onrender.com/mcp) with a per-user bearer token. Point the token example above at the HTTPS origin.
4. The demo allows eight Gemini calls per minute and 100 per Node process. A turn can make two calls. After the cap, deterministic responses and catalog retrieval continue. Restarting resets the counters. Configure account-level limits separately if needed.
5. Free services can take about a minute to wake after 15 minutes idle. Export any needed data before the free database expires after 30 days. See [Render free limits](https://render.com/docs/free).

Photo sources and font license are in [ASSETS.md](ASSETS.md).
