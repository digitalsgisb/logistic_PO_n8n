# Logistic Digital

An internal Toyota and Perodua PO converter. Toyota retains local Ollama extraction through n8n and its date-based Kanban workbook. Perodua uses Python extraction and SQLite-backed PG/PM/PK exports. Both companies appear in Daily dispatch Review and Orders by date.

The interface uses a compact Sugihara Grand Industries logo, Digital Transformation Unit branding, and a dark-blue palette with a subtle animated gradient. The header and desktop sidebar stay fixed while content scrolls. Animation respects reduced-motion preferences. PO numbers go in Remarks beside their trip: `SGIS12AA0747-SA` for Shah Alam and `SGIS13FA5002-BR` for Bukit Raja. Original order IDs are retained separately for source validation. POs are grouped by their printed delivery date, even when one PDF contains several dates. Each date has a saved draft Excel. The operator marks a date complete only after all its POs have arrived; this unlocks the download. A later changed PO reopens the date for review and a revised Excel. Repeated POs are counted once. Tagging review and printing remain available after each upload.

## Rack tagging and Windows printing

The workspace follows **Upload → Review**, with tagging print controls available during review. Choose **PO + tagging** for the complete task, select both PDFs, and click **Process documents**. The tagging PDF waits for PO processing before quantity checks. **PO only** and **Tagging only** remain available. Completed uploads collapse into a summary. **Orders by date** is a separate sidebar view for saved dates, completion, and Excel downloads; the dispatch screen has a link to it. Clean page previews start collapsed; warnings open automatically. Copy changes clear print confirmation. Use **New batch** to start over; after a refresh, select the tagging file again under Documents.

Choose **Daily dispatch** in the sidebar to upload and review documents, or **Orders by date** for saved history. Small-tag pages default to one copy each. Each small tag represents one rack (repeated part tags count separately). The large page is identified by its ORDER NUMBER and SKID NO fields and matched by destination, delivery sequence, supplier, dock and lane. Its copies equal two per rack, except Shah Alam `238X`, `HU82`, which need one per rack. Bukit Raja `614`/`614V` needs one copy per 60 PO pieces, rounded up; without a matching PO, its small-tag count is provisional and requires manual verification. HU83 (HOOK) always contributes exactly two large-page copies total, including when the PO lists three racks. The supplied six-rack example produces two original small-tag sheets plus twelve large-page copies: fourteen printed pages.

Convert the POs first to cross-check rack counts against validated orders in the current batch. When matched, the PO's ORDER (KANBANS) drives copies and the table compares PO racks with tags found. Standalone tagging uses the small-tag count and explicitly asks the user to verify it against the PO. Unknown pages, missing identifiers, duplicate rack covers, unknown parts, and count discrepancies display review notes. The user can select page types, edit copies, or set zero to exclude a page. They must confirm review before preparing the print packet; changing a count clears confirmation. Limits are 100 source pages, 500 copies per page and 1,000 output pages.

**Choose printer & print** opens the browser print dialog on the user's Windows computer. Printer, colour and driver settings are chosen there; no Linux printer access or local print agent is required. Use A4 portrait, single-sided, Copies **1**, and disable browser headers/footers. Repeated pages are already present in the packet. Rendering preserves the source page proportions as high-resolution images. The app cannot confirm physical printer completion or silently enumerate Windows printers. No print is sent without confirmation in the browser dialog.

Tagging PDFs are processed for review and kept in browser memory for preview/printing; they are not saved as job attachments. Refreshing requires uploading them again. Rebuild both API and web after pulling this feature.

![Toyota PO Converter interface](docs/frontend-preview.png)

## Deploy on the AI Atom PC

Repository: https://github.com/digitalsgisb/logistic_PO_n8n

Prerequisites: Docker Engine with Compose, an existing n8n container, and the existing Ollama model `glm-4.7-flash:q8_0`. The application does not replace or upgrade either existing service.

```bash
git clone https://github.com/digitalsgisb/logistic_PO_n8n.git
cd logistic_PO_n8n
```

Create `.env` from `.env.example`. Generate three different secrets: a pilot password of at least 12 characters, and session/service secrets of at least 32 characters. If Node 24 is installed, `npm ci && npm run setup` generates this file without printing secrets or overwriting an existing file. With Docker only:

```bash
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work node:24.12.0-bookworm-slim node scripts/setup.ts
```

Edit `.env` locally. Set:

| Setting           | Value                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `N8N_NETWORK`     | Existing n8n Docker network, shown by `docker network ls`                                                  |
| `N8N_WEBHOOK_URL` | Production webhook, usually `http://n8n:5678/webhook/toyota-po`; use the existing container's service name |
| `BIND_IP`         | `127.0.0.1` for the local tunnel origin; use `100.109.37.96` only when direct Tailscale access is required |
| `WEB_PORT`        | `3500`                                                                                                     |
| `PILOT_USERNAME`  | Bootstrap administrator account, default `pilot`; additional operators are added in the app                |
| `COOKIE_SECURE`   | `false` for HTTP over Tailscale; `true` behind HTTPS                                                       |

Do not put `.env` into Git. The repository ignores credentials, runtime storage, generated outputs, and the supplied original business documents.

### Import and connect n8n

1. Import `workflows/toyota-po-converter.json` as a **new** workflow.
2. Create an **HTTP Header Auth** credential named **Toyota Internal API**. Header name: `X-Service-Secret`. Header value: the exact `SERVICE_SECRET` from `.env`.
3. Select that credential in **Toyota Job Webhook**, **Claim Next Page**, and **Save Page Result**.
4. Select your existing Ollama credential in **Ollama Chat Model**. Confirm `glm-4.7-flash:q8_0` is available.
5. The two backend HTTP nodes use `http://toyota-api:3000`. Compose adds that alias to the selected n8n network. No backend public port is needed.
6. Publish/activate the workflow. Use its production webhook, not the test webhook, in `.env`.

The workflow performs one extraction at a time. It retries failed extraction once, then reports the error and continues. The application validates results and generates workbooks. n8n's successful execution data is not retained; configure normal n8n execution pruning for failed executions as appropriate for your instance.

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=80 api
```

Open **http://127.0.0.1:3500** on the server, or use the hostname configured in your tunnel, and sign in with the account from `.env`. Upload the sample PDF and verify that the sample date holds four orders and nine item lines, then mark it complete to download its workbook.

### Accounts and persistent sign-in

The `.env` pilot login is created as the bootstrap administrator the first time the API starts. Open **Account** in the top bar to add or remove operator accounts and to change your own password. Operators share the logistics workspace but cannot manage other accounts.

Accounts and sessions are stored in the persistent `toyota-data` volume. Sessions have no server-side expiry and active browser cookies are renewed on every request, so rebuilding or updating the containers does not sign users out. Browsers impose their own persistent-cookie limit (commonly 400 days), and signing out, deleting an account, clearing browser data, or removing the Docker volume still ends the session. A password change signs out that account's other sessions.

### Existing deployment: switch to localhost:3500

Pull the update and edit the existing `.env` on the server. Preserve its credentials and n8n settings; change only:

```dotenv
BIND_IP=127.0.0.1
WEB_PORT=3500
```

Apply the new port mapping:

```bash
docker compose up -d --no-deps web
curl -I http://127.0.0.1:3500
```

Set the `logistic.sugidigital.org` tunnel route to service type **HTTP** and URL **localhost:3500**. The connector must share the server's network namespace for this localhost address to work. This replaces the app's old port 8088 mapping; other tunnel routes retain their own service settings. Existing `.env` files override Compose defaults, so pulling the repository alone does not change a deployed port.

### Updates and persistent data

```bash
git pull --ff-only
docker compose up -d --build
```

Jobs, original uploads, extracted values, outputs, user accounts, and login sessions are stored in the `toyota-data` volume. Back up that volume if required. Do not use `docker compose down -v` when keeping jobs or accounts. New application versions preserve the volume; interrupted work is marked retryable after restart. Files and job records expire after seven days by default; accounts and sessions do not.

Signed-in users can choose **Delete date** on an individual batch in **Orders by date**. Administrators can use **Clear history** to remove all saved PO dates, draft and released Excel files, upload jobs, and uploaded PDFs. Both actions ask for confirmation. Accounts, sign-in sessions, and the Excel template stay in place. Finish any running upload first. The date board groups cards by year. Use **Year** and **Sort dates** to narrow or reorder the list.

For the combined-output update, keep your working `.env`, Compose networking changes, and n8n workflow URLs. Only the application needs rebuilding. Existing job downloads remain available while retained. New uploads feed persistent date records; use **New batch** to add more POs. Retrying a partial job updates the affected date drafts without double counting.

The trip-sequence correction and larger Remarks text require rebuilding the **API**, which generates the workbook; rebuilding only `web` will not apply them. Run `docker compose up -d --build` after pulling, then start a new batch and upload the PDFs again. The API reads the printed delivery sequence from the saved PDF text, so the existing n8n workflow and extraction schema remain compatible. The bundled prompt now clarifies the distinction between route and trip, but reimporting the workflow is not required for this fix.

## Local development

Requires Node 24.12 or later. SQLite uses Node's built-in driver; its experimental warning on Node 24.12 is expected.

```bash
npm ci
npm run setup
```

Set a reachable `N8N_WEBHOOK_URL` in `.env`. Set `HOST=127.0.0.1` for local development. In two terminals:

```bash
node --env-file=.env --import tsx server/index.ts
npm run dev:web
```

Open http://127.0.0.1:5173. If n8n runs on another computer, its two HTTP nodes must point at a reachable address for this development backend, and the backend must bind to that network interface. Production Compose uses internal service names instead.

## Validation

```bash
npm test
npm run build
```

Tests generate synthetic text PDFs and cover authentication, uploads, duplicate file detection, PDF overlay deduplication, source-grounded validation, multi-page orders, partial failures, restart/retry, stale callbacks, Excel cells, and confirmation-gated date downloads. They do not require your source PDF or an AI server.

To test the original sample with the real AI model, place `TOYOTA PO.pdf` in the root (ignored by Git), or set `SAMPLE_PDF` to its path:

```bash
OLLAMA_URL=http://100.109.37.96:11434 npm run sample -- --live
```

Outputs go to `outputs/combined-live-sample/`. Without `--live`, the sample script uses known fixture extraction values in `outputs/combined-fixture-sample/`; that mode tests mapping and rendering, not AI accuracy.

## Mapping and template

- The template is `templates/toyota.xlsx`, containing only `ASSB2016`.
- Item-code headers map deterministically to columns D–AD. Bukit Raja occupies D–U and Shah Alam V–AD.
- Trip quantity rows begin at 13 and repeat every three rows. The trip comes from the last two digits of the printed `YYYYMMDDNN` delivery sequence: `2026090301` is Trip 1, `2026090302` is Trip 2. The first eight digits must match the delivery date, and trips 01–10 are supported. Missing, conflicting, or invalid sequences require review.
- `WS02-NN` and `WM02-NN` are route identifiers, separate from the trip. For example, the sample Bukit Raja order has route `WM02-03` but sequence `2026090302`, so its quantities and Remarks belong to Trip 2. HU83 retains route `WS02-01` even when `PA1-10` is also printed.
- Only CBOX (`614`, including printed `614V`) and HOOK (`HU83`) write total pieces into `QTY`. Every other part writes total pieces into `KB NO`, with its `QTY` cell blank. This applies to Trips 1–10. Orders sharing a delivery-date workbook, trip, and item code are added into the designated cell; conflicting part numbers require review.
- Suffixed PO numbers appear once per order in column AE (Remarks), within that trip's three rows, in bold 24-point text. Wrapped Remarks rows expand when needed. DO.NO, ETA, and outstanding cells remain blank.
- Matching stars are restricted to CBOX and HOOK quantities and their corresponding PO references in Remarks. Other parts' KB NO quantities and ordinary PO references have no stars. Stars are assigned separately within each delivery-date workbook, trip, and destination; one base PO stays unmarked, preferring an ordinary PO when available. HOOK receives the first star when paired with an ordinary PO. PO-number ordering makes assignments independent of upload order. Shared CBOX/HOOK quantities list contributing nonempty labels below the total; quantity cells remain numeric for calculations.
- Every generated daily sheet uses A4 landscape with the template print area fitted to one page wide and one page tall. Pull and rebuild the API (`docker compose up -d --build`), then start a new batch to apply these settings and star labels to downloads.
- The source delivery sequence and arrival/delivery date are validated, even when the pickup date differs. The workbook header and `Toyota_YYYY-MM-DD_Combined.xlsx` filename use the printed delivery date. Every validated upload updates that date's saved draft, including dates shared across uploads or mixed within one PDF. Drafts and date records remain after short-lived upload jobs expire. Downloads unlock only after the operator marks the date complete.
- Repeated order pages are deduplicated; missing pages and conflicting versions require review. Source orders remain separate in extraction records. Within one order, repeated matching items are summed only when part and pack details agree.
- Matching source identifiers and numeric values is mandatory. Unknown destinations/codes/routes, ambiguous dates, missing items, and quantity discrepancies do not produce a ready workbook.

### Printed 614V item codes

Printed `614V` is accepted as an alias of the existing Bukit Raja `614` template item. PO rows still have to match their exact printed identifiers and quantities before the validated item code is normalised. With a matching validated PO, tagging combines the total pieces for `614V` and `614` on that cover and calculates **one rack tag per 60 pcs, rounded up**: 1–60 pcs = 1 tag, 61–120 pcs = 2 tags, 121–180 pcs = 3 tags. This overrides the kanban-based copy count for this part; the table shows the piece quantity and copy rule. Without a matching PO, small-tag counts are provisional and a review note asks for the PO or a manually verified copy count. Other unknown codes and wrong destinations still require review.

After pulling this fix, rebuild the API and web with `docker compose up -d --build`, then start a new batch and upload the PO and tagging PDF together to rerun validation.

### Editing the Excel template yourself

1. Copy `templates/toyota.xlsx` as a backup. Open `templates/toyota.xlsx` in Microsoft Excel and edit the `ASSB2016` sheet. Save as `.xlsx` in the same location; keep the worksheet name.
2. For visual changes, edit colours, borders, fills, static labels, column widths, and row heights. Keep the item-code headings in row 8 and their columns D–AD; the converter checks them before writing. Keep the trip layout at rows 13, 16, 19, and every three rows through row 40, and the Remarks cells in column AE.
3. Leave generated cells blank in the template: date `F4`, trip quantity cells, and Remarks `AE13:AE42`. The converter writes those values for each new file. Each PO has its own Remarks cell, with extra rows added within crowded trips. The writer sets column widths, fonts, A4 landscape and a print area extending through the last trip, fitted to one page; edit `server/workbook.ts` to change these settings.
4. Run `node node_modules/typescript/bin/tsc --noEmit` and `node --import tsx --test tests/mapping.test.ts`, then generate a fresh workbook and check it in Excel's Print Preview. Rebuild the deployed API for a template change (`docker compose up -d --build api`). Every download regenerates the workbook from saved POs using the current writer and template, including dates completed before an update. Dates stay complete and keep their original order history; no reopening or PDF re-upload is needed for layout updates. Previously downloaded copies must be downloaded again.

### Rebuilding the legacy template

The original `.xls` is deliberately not committed because it contains unrelated customer sheets. Put it at `templates/source.xls` locally, install LibreOffice, then run:

```bash
npm run prepare:template -- templates/source.xls
```

This converts with LibreOffice, retains `ASSB2016`, clears example values, and corrects the repeated Trip 4 label to Trip 5. Visually review the output before replacing the deployed template. `SOFFICE_PATH` can select a non-default LibreOffice executable.

The initial bundled template was prepared from the source BIFF cells, styles, dimensions, and merges using `scripts/extract-xls.py` because LibreOffice was unavailable on the development computer. That fallback template stores A3 landscape with print area A4:AE42; it is not represented as a LibreOffice-verified conversion. The normal regeneration route above uses LibreOffice and retains its converted print settings. The workbook generator overrides the paper settings to A4 landscape, fitted to one page per daily sheet, for every download.

## Pilot limits and troubleshooting

- Only text-based PDFs are supported. Scanned and password-protected PDFs need an original/unlocked copy.
- Defaults: 20 files, 20 MB each, 100 MB per batch, and 100 pages per file. When increasing the batch limit, also increase Nginx's `client_max_body_size` in `deploy/nginx.conf`.
- Uploads save valid orders under their printed dates alongside any review errors. Retry reprocesses unsuccessful pages and updates date drafts without double counting. Incomplete dates have no downloadable Excel.
- “Unable to start processing”: verify the workflow is published, network/service names resolve, and the service secret matches.
- “No response from processing”: inspect n8n execution logs; fix the model/connection issue, then retry. The timeout defaults to 15 minutes without page progress.
- A review error caused by incorrect source data requires a corrected upload; the pilot does not include an in-browser editor.
- The API also reads the unique printed `WS02-NN`/`WM02-NN` route and order pagination directly, ignoring unrelated `PA1-10` lane identifiers. Duplicate copies of one page marker are accepted; missing, invalid, or conflicting source routes/page markers remain blocked by validation. All schema fields now use validated source text where readable, with AI fallback for fields that cannot be parsed deterministically. Rebuild the API and retry the batch after updating.
- The API reads destination from the printed plant name (`SHAH ALAM`, `BUKIT RAJA`, or `BKT RAJA`) instead of the AI destination field. A missing or conflicting plant name in the PDF still requires review. Rebuild the API and retry the affected batch after updating.
- For PO-number extraction, the API uses the unique printed `SGIS` order ID rather than the model's version (which can include a barcode prefix or destination suffix). Missing or conflicting printed IDs still require review. After updating, rebuild the API with `docker compose up -d --build api`, then use **Retry unsuccessful POs** on the affected batch. Late PDS uploads are supported and merge into the printed delivery date; upload timing does not cause an invalid-identifier error.
- This pilot does not update monitoring workbooks, Microsoft 365, or other customers' records.

See `docs/verification.md` for the implementation's recorded checks and deployment limitations.

---

## Toyota and Perodua integration

Perodua processing and the shared review/history interface are now included.
Perodua data uses new tables inside the existing `DATA_DIR/jobs.sqlite` database;
Toyota retains its existing n8n/Ollama workflow and date-based Kanban export.
See [Perodua SQLite setup, tables and verification](docs/perodua-sqlite.md).
