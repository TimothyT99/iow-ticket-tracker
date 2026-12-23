# IoW Festival Ticket Price Tracker

Tracks resale prices for Isle of Wight Festival adult weekend tickets (camping and non-camping) on Twickets.
Scrapes every 15 minutes via cron-job.org → GitHub Actions, stores data in JSON,
and serves a live dashboard via Netlify.

**What it does:**
- 📊 Tracks all-in prices over time (listed price + ~15.9% Twickets buyer fee)
- ⛺ Captures both camping and non-camping weekend tickets — tagged separately in data and charts
- 💸 Infers likely sold prices from listing disappearances, classified as "likely sold" or "removed/relisted"
- 🎯 Generates buy/sell timing signals vs Ticketmaster current price (camping only)
- 🏷️ Marks key milestones on charts: lineup announcements, sell-out, Ticketmaster transfer window
- 📣 Shows a sold-out banner site-wide when primary sales close
- 📱 Mobile-responsive dashboard
- 🗂 Multi-year — works for 2026, 2027, and beyond

> **Status (23 Jun 2026):** IoW Festival 2026 is **complete** (sold out 15 May, held 18–21 Jun). The tracker is now in **off-season / historical** mode — the dashboard defaults to **2027**, 2026 is a frozen archive (tagged "— complete" in the year selector), and the scraper idles cleanly until 2027 goes on sale. 2027 resale is expected to open in **early July 2026**; little further activity until **Sep/Oct** (lineup / main sale).

---

## Season lifecycle (how it behaves year-round)

The tracker is built to run continuously across years and degrade gracefully between festivals. Behaviour by phase:

- **In season (festival is upcoming):** scraper collects Twickets resale data at the configured cadence; dashboard defaults to that year; buy/sell signals are live.
- **At festival close:** once `festival.date` has passed, the dashboard automatically switches its default to the next configured year, marks the finished season "— complete", and shows a **🏁 Festival Complete** state instead of a live signal (no more "−N days to festival" nonsense). The finished season's data stays fully browsable via the year selector.
- **Post-festival / off-season:** the Twickets event page disappears, so the scraper detects there is no configured upcoming festival and **exits 0 cleanly** (no failures, no junk data). An upcoming year that isn't on sale yet shows "isn't on sale yet — tracking starts automatically once tickets go on sale".
- **Next presale:** provided the scrape workflow is enabled (see the runbook, step ④), the moment you set the next year's `twicketsEventId` + `twicketsUrl` (+ face values) in `events.json`, the scraper **auto-resumes** from the next run and the dashboard flips from the placeholder to live data — no code change required. Event-specific scheduled tasks should be recreated fresh at this point so they bind to the current model.

> The scraper targets the *soonest configured festival that hasn't happened yet*, never the calendar year — so it never wastes runs on a finished event and never silently skips next year. Empty markets are recorded as `marketEmpty`, not treated as errors; only an unrecognisable page (DOM change) fails loudly.

---

## Ticket types tracked

Ticketmaster sells **Camping** and **Non-Camping** weekend tickets at the **same face value**
(£368 standard in 2026). The split is a capacity planning mechanism — Ticketmaster asks which
you intend so they can manage campsite numbers, not a difference in festival access. Both give
full access Thursday–Sunday.

> *"Please let us know if you're planning to camp on-site by choosing the relevant ticket option.
> Whatever you choose, you'll still have access to the site from Thursday to enjoy the full weekend
> of entertainment."* — Ticketmaster booking confirmation

**On resale, the two types behave differently.** Sellers often list non-camping tickets cheaper
(assuming lower demand), and some buyers actively seek them out at a discount if they have camping
sorted elsewhere. This psychological price gap is real even though the underlying product is identical.

Both types are tracked and tagged. **Stats, signals, and primary trend lines use camping tickets**
(more supply). Non-camping is shown as a lighter secondary series on the trends chart and badged
in all tables — so any price divergence is measurable over time.

**Tier classification** (`classifyTier()` in `scraper/scrape.js`, mirrored in the dashboard):

| Priority | Keyword match | Result |
|---|---|---|
| 1 | `glamping`, `ferry`, `car park`, `child`, `coach`, `bus`, `lanyard`, `campervan`, `infant`, `nature calls`, `facilities`, etc. | Excluded |
| 2 | `non-camping`, `no camping`, `non camp`, etc. | `non_camping` |
| 3 | `camping`, `camp` | `camping` |
| 4 | `general admission`, `general admit` | `non_camping` (confirmed real festival tickets) |
| 5 | Anything else | Excluded |
| 6 | Price-plausibility floor: a camping/non-camping listing priced **below £168** (≈45% of face value) | Excluded — it's a multi-item lot priced as a total, not a single ticket |

Non-camping keywords are checked before camping keywords to avoid false positives on tiers
like "Weekend Adult Non-Camping" that contain "camping" as a substring. Plain "General Admission"
tiers are confirmed genuine festival tickets on Twickets (verified by direct listing inspection);
ferry/coach add-ons are caught by priority 1 before reaching this check.

**Why the price floor + extra exclusions (added Jun 2026):** campervan-pitch passes (e.g. "Campervan
with Power", listed up to £527), and multi-item lots priced as a single total ("1× Car, 1× Weekend
camping" at £143.75; "1× adult, 1× Infant camping") were slipping through as `camping` and skewing the
stats — especially the floor. They're now excluded by keyword and by the £168 plausibility floor in both
the scraper and the dashboard. The dashboard also honours a stored `type: "excluded"` flag (set by the
Jun 2026 historical cleanup) and applies the price floor at read time, so old data displays clean too.
The cheapest genuine single ticket all 2026 season listed at £170.20 — comfortably above the floor.

---

## Pricing model

All prices shown on the dashboard are **all-in estimates** — the listed asking price plus the
Twickets buyer fee (~15.9% on the transaction price, added at checkout). This makes resale prices
directly comparable to face value purchases where fees are typically bundled.

> Ticketmaster Verified Resale is now live alongside Twickets. Spot prices observed from £200.60 base (28 May 2026) but volatile and not always purchasable — logged in `events.json` as `ticketmasterVerifiedResaleSnapshots` for reference. The `ticketmasterCurrent` signal baseline stays at £320 (last reliable pre-sellout price).

The 15.9% model is accurate to within ~£2 on typical listings. The actual Twickets rate varies
slightly (15–15.93% depending on transaction value) but the overestimate is acceptable for
comparison purposes.

Reference baselines (stored in `public/data/events.json` → `baselines`):

| Baseline | Price | Notes |
|---|---|---|
| Ticketmaster face value | £368 | Standard adult camping — primary sales now closed (sold out 15 May 2026) |
| Ticketmaster last price | £320 | Price at sell-out — no longer purchasable via primary sales |
| Owner early bird | £231.35 | Sky early bird, purchased Jun 2025, fees bundled |
| Resale purchase | £243.45 | Twickets Apr 2026: listed £223, offer £210 accepted + £33.45 fee |

---

## Key events / announcements

Events are stored in `public/data/events.json` → `announcements[]` and drive:
- Vertical marker lines on all three trend charts (colour-coded by type)
- A global sold-out banner across all dashboard tabs
- Banner on the Price Trends tab for upcoming lineup announcements

| Type | Colour | Effect |
|---|---|---|
| `lineup_1`, `lineup_2` | Amber | Trend chart marker + banner when within 30 days |
| `sold_out` | Red | Trend chart marker + global sold-out banner across all tabs |
| `ticket_transfer` | Blue | Trend chart marker only (Ticketmaster opens e-ticket transfers) |
| `policy_change` | Orange | Trend chart marker only (site policy change that may affect demand/supply) |
| `price_is_wight` | — | Recorded in data only, no chart line (resident discount scheme, not a market signal) |

The buy/sell signal logic only reacts to `lineup_1`/`lineup_2` announcements — all other
event types are intentionally excluded from signal proximity calculations.

---

## Scrape schedule

Twickets IoW listings are active between **07:30–21:00 UK time** with zero overnight activity.
At peak season (post sell-out), listings sell within minutes of posting.

| Period | Primary trigger | Fallback | Runs/day |
|---|---|---|---|
| Peak season (Mar–Jun) | cron-job.org every 15 min, 07:00–23:00 BST | GitHub Actions hourly 07:00–21:00 UTC | ~64 |
| Off-season (Jan–Feb, Jul–Dec) | — | GitHub Actions once daily 08:00 UTC | 1 |

**Why cron-job.org?** GitHub's own scheduler throttles `*/15` cron jobs on public repos to
roughly hourly. cron-job.org triggers the workflow via `workflow_dispatch` on a reliable
15-minute schedule. GitHub Actions serves as a fallback if cron-job.org goes down.

**Why keep the repo public?** At 15-min frequency (~2 min/run × 64 runs/day), a private repo
would exhaust the free 2,000 min/month budget in ~15 days. Public repos have unlimited minutes.

The scraper deduplicates within a 12-minute window to prevent double-runs. On concurrent runs
(cron-job.org and the hourly GitHub Actions fallback both fire at :00), the commit step uses
`git push || (git pull --rebase origin main && git push)` to retry cleanly.
On transient Twickets failures the scraper retries up to 3 times (15s, 30s waits).
On failure, a screenshot is uploaded as a GitHub Actions artifact for debugging.

---

## Stale-data alert

Warns when price data stops arriving, whatever the cause: GitHub disabled the workflow, the token or
cron-job.org died, or Twickets changed its page. Nothing in it runs on GitHub Actions.

- **Email:** `/health` on the Netlify site returns `200` when all is well and `503` when it isn't.
  cron-job.org polls it and emails on failure.
- **Dashboard:** the same check shows an amber banner across every tab.

| Condition | Alerts when |
|---|---|
| Peak (Mar–Jun) | No snapshot for 12 hours (the normal overnight gap is about 7.5) |
| Off-season (Jul–Feb) | No snapshot for 3 days |
| Twickets page configured, no data yet | Immediately, until the first snapshot lands |
| No upcoming festival has a `twicketsUrl` | Never on data age — no snapshots are expected |
| GitHub itself has disabled the scrape workflow | Always, including off-season |
| You disabled the workflow by hand | Not in itself; the data-age limits above still apply |

The last check uses GitHub's public API. If GitHub is unreachable or rate-limits the request it is
skipped, and the data-age check still applies. Limits live in `public/freshness.js`; run `npm test` after changing them.

**Set up the email (once, ~2 minutes)** at [console.cron-job.org](https://console.cron-job.org) → **Create cronjob**:
1. **Title:** `IoW stale-data alert`
2. **URL:** `https://YOUR-SITE.netlify.app/health`
3. **Schedule:** every 6 hours
4. **Notifications:** tick all three (execution fails, succeeds after failing, job is disabled)
5. Save and click **Run now**

cron-job.org disables a job after more than 25 consecutive failures, about 6 days at this schedule. If an
alert went unfixed for that long, re-enable this job as well.

---

## Setup (one-time, ~25 minutes)

### 1. Move to your Development folder

```bash
cp -r ~/Documents/IoW/iow-ticket-tracker ~/Development/iow-ticket-tracker
cd ~/Development/iow-ticket-tracker
```

### 2. Create the GitHub repo

```bash
git init
git add .
git commit -m "Initial commit"
```

Then on GitHub: **New repository** → name it `iow-ticket-tracker` → **Public** → don't initialise with README.

```bash
git remote add origin https://github.com/YOUR_USERNAME/iow-ticket-tracker.git
git branch -M main
git push -u origin main
```

### 3. Connect to Netlify

1. Go to [app.netlify.com](https://app.netlify.com) → **Add new site** → **Import an existing project**
2. Connect to GitHub, select `iow-ticket-tracker`
3. Build settings:
   - **Build command:** *(leave blank)*
   - **Publish directory:** `public`
4. Deploy — your dashboard is live

### 4. Set up cron-job.org (15-min reliable scraping)

**4a. Create a GitHub fine-grained token**
1. GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
2. Name: `iow-cron-trigger`
3. Expiration: custom, one year ahead. Put a renewal reminder in your calendar two weeks before it
4. Repository access: **Only select repositories** → `iow-ticket-tracker`
5. Permissions → Repository permissions → **Actions: Read and write** (nothing else)
6. Copy the token (shown once only)

**4b. Create the cron-job.org job**
1. Log in at [console.cron-job.org](https://console.cron-job.org) → **Create cronjob**
2. **Title:** `IoW ticket scraper`
3. **URL:** `https://api.github.com/repos/YOUR_USERNAME/iow-ticket-tracker/actions/workflows/scrape.yml/dispatches`
4. **Schedule:** Custom → Hours: 6–22, Minutes: 0,15,30,45
5. Advanced → **Request method:** POST
6. Advanced → **Headers:**
   - `Authorization` → `Bearer YOUR_TOKEN`
   - `Accept` → `application/vnd.github+json`
7. Advanced → **Body:** `{"ref":"main"}`
8. Notifications: tick **execution fails** and **job is disabled**. An expired token shows up here first:
   the GitHub fallback keeps data arriving, so the stale-data alert may stay quiet
9. Save and click **Run now** to verify — should return `204 No Content`

**4c. Create the stale-data alert job** — see [Stale-data alert](#stale-data-alert)

### 5. Verify everything works

1. On GitHub → **Actions** tab → confirm a `workflow_dispatch` run succeeded
2. Check `data/snapshots.json` has a new entry
3. Check the Netlify dashboard is showing live data

---

## Day-to-day usage

### Run a manual scrape
GitHub → Actions → "Scrape Twickets Ticket Prices" → **Run workflow**

Or locally:
```bash
cd scraper
npm install
npx playwright install chromium
node scrape.js          # full scrape
node scrape.js --dry-run # preview only, no file write
```

### Debug a failed run
Go to GitHub → Actions → the failed run → scroll to **Artifacts** → download
`failure-screenshot-XXXXX` to see what Twickets showed the scraper.

### Renew the cron-job.org token (yearly)
1. GitHub → Settings → Developer settings → Personal access tokens → regenerate `iow-cron-trigger`
   (if it is still the old 90-day classic token, create a fine-grained one instead — Setup step 4a)
2. cron-job.org → edit the job → update the `Authorization` header with the new token
3. **Run now** should return `204`. Re-enable the job if cron-job.org had disabled it

### Record a sell-out or key milestone

Edit `public/data/events.json` to add/update the event:

```json
"soldOut": true,
"soldOutDate": "2026-05-15",
"announcements": [
  {
    "date": "2026-05-15",
    "type": "sold_out",
    "label": "Sold Out",
    "description": "IoW Festival 2026 officially sold out — Twickets is now the only route to tickets",
    "confirmed": true
  },
  {
    "date": "2026-05-27",
    "type": "ticket_transfer",
    "label": "TM Transfers",
    "description": "Ticketmaster e-ticket transfers now open",
    "confirmed": true
  }
]
```

Commit and push — the sold-out banner appears immediately, chart markers update on next page load.

### Update lineup announcement dates

Edit `public/data/events.json` when dates are confirmed:

```json
{ "date": "2026-09-24", "type": "lineup_1", "label": "Lineup 1",
  "description": "Headliner announced", "confirmed": true }
```

Commit and push — the chart marker and announcement banner update automatically.

### Update Ticketmaster current price

If Ticketmaster changes the price (or primary sales close), update `baselines.ticketmasterCurrent`
in `public/data/events.json`, then commit and push.

### Starting a new season (any year — the runbook)

This is the once-a-year checklist for onboarding the next festival (2027, 2028, …). The tracker is
built to do most of the transition automatically (see **Season lifecycle** above); the steps below are
the bits that need a human. Do them in this order, as each trigger occurs. Replace `YYYY` with the year.

**First, make sure the year skeleton exists** in `public/data/events.json` under `years.YYYY` — at
minimum a `festival.date` and `venue`. (2027 onward is usually pre-seeded; if not, copy a previous
year's block and clear the data fields.)

**① When primary tickets go on sale (early bird / pre-sale)** — record the owner purchase so it's
never lost and shows in the dashboard's *Reference Purchases*:

```jsonc
// years.YYYY.baselines  → add:
"baselines": { "ownerEarlyBird": 259 },          // all-in price you actually paid

// historicalBaselines.years.YYYY  → add a record (mirror a previous year):
"YYYY": {
  "purchaseDate": "2026-06-25",
  "ticketTypes": { "tier1_presale_early_bird_camping": { "faceValue": 259, "qty": 1, "type": "camping" } },
  "orderTotal": 259,
  "notes": "Tier 1 pre-sale early bird (camping), bought on on-sale day at £259 all-in."
}
```

Optionally add an on-sale milestone to `years.YYYY.announcements`:
`{ "date": "2026-06-25", "type": "onsale", "label": "Early bird on sale", "confirmed": true }`.

**② When the Twickets resale event appears** (often a bit later — listings only exist once people have
tickets to resell) — wire it up and the scraper auto-starts on its next run:

```jsonc
// years.YYYY  → set:
"twicketsEventId": "PASTE_ID",                                  // the number after /event/ in the URL
"twicketsUrl": "https://www.twickets.live/en/event/PASTE_ID",
"faceValues":  { "adult_camping": 390 },                       // standard adult camping face value
"baselines":   { "ticketmasterCurrent": 390, "ownerEarlyBird": 259 }  // standard price → enables the "vs TM" badge
```

Setting `ticketmasterCurrent` also flips the *Reference Purchases* badge from "standard price TBC" to a
real comparison. Commit/push (or just edit `public/data/events.json` directly on GitHub).

**③ Recreate the two scheduled tasks** (they were disabled at the previous festival's close):
the daily health-check and the 4×/day Ticketmaster price check. **Create them fresh** rather than
re-enabling — that binds them to the current model. Point them at the new year's Ticketmaster event URL.

**④ Check the pipeline is switched on.** GitHub disables scheduled workflows after 60 days without repo
activity, so after a quiet off-season: re-enable "Scrape Twickets Ticket Prices" under GitHub → Actions,
re-enable both cron-job.org jobs if they were disabled, and renew the token if it expires this season
(see the Token RTF for the expiry). Then open `/health` on the site: it should return `"ok": true`
after the first scrape.

**⑤ As the season runs:** when a lineup is announced, set the matching entry in
`years.YYYY.announcements` to `"confirmed": true` with the real date; keep `baselines.ticketmasterCurrent` current.

**Logging primary / pre-sale prices** (the "🎟️ Primary / Pre-Sale Pricing" table on the upcoming-year
Market tab) — add a row to `years.YYYY.primaryPriceHistory[]` each time a phase opens, sells out, or its
price changes:

```jsonc
"primaryPriceHistory": [
  { "date": "2026-06-25", "tier": "Tier 1 Pre-Sale (early bird, camping)",
    "allIn": 259,                       // price incl. fees; or use "listPrice" for the pre-fee figure
    "status": "on_sale",                // on_sale | sold_out | increased | closed | upcoming
    "note": "Pre-sale opened; owner bought 1× camping at £259 all-in." }
]
```

The table shows automatically for any year that has at least one row. *(A future option to populate this
automatically is logged in BACKLOG #15b.)*

**What happens automatically (no action needed):**
- The dashboard **defaults to the soonest upcoming year** and tags finished ones "— complete".
- The scraper **auto-targets the soonest configured, not-yet-past festival**, writes `marketEmpty` on dry
  days, and **exits cleanly off-season** — so it never fails on a finished or not-yet-listed event.
- Bundles / non-ticket passes (campervan, car, infant, sub-£168 lots) are **excluded automatically** by
  the hardened classifier.
- At festival close the dashboard flips to the **🏁 Festival Complete** state and the season becomes a
  historical archive. The only manual close-out tasks are: tag `vYYYY-final` in git, disable the two
  scheduled tasks, and write a one-line season summary into `years.YYYY.notes`.

---

## Project structure

```
iow-ticket-tracker/
├── .github/workflows/scrape.yml   ← GitHub Actions (fallback hourly + daily; primary trigger is cron-job.org)
├── scraper/
│   ├── scrape.js                  ← Playwright scraper (retries 3×, concurrent-push safe, screenshots on failure)
│   ├── package.json
│   └── package-lock.json          ← Required for Actions npm + Playwright cache
├── data/                          ← Written by scraper bot
│   └── snapshots.json             ← All price snapshots (also mirrored to public/data/)
├── netlify/functions/health.mjs   ← /health endpoint for the stale-data alert
├── test/                          ← npm test
├── public/                        ← What Netlify serves
│   ├── index.html                 ← Dashboard (no build step)
│   ├── robots.txt                 ← Asks crawlers to skip the data files
│   ├── freshness.js               ← Stale-data rules, shared by the dashboard and /health
│   └── data/
│       ├── snapshots.json         ← Mirror of data/snapshots.json (written by scraper on each run)
│       └── events.json            ← Single source of truth: festival config, baselines, announcements & historical purchases
└── netlify.toml
```

> **`public/data/events.json` is the only copy of events.json.** The scraper reads it directly.
> Edit it in place — no mirroring needed.
>
> `snapshots.json` is written to both `data/` and `public/data/` by the scraper on every run.
> Never edit snapshots.json manually.

---

## Versioning

Code changes use commit messages in the format `type(vX.XXX): description` — e.g. `fix(v1.004): update selectors`. The automated bot commits (`data: snapshot …`) are not versioned. Current code version: **v1.006**.

To tag a release after a code commit:
```bash
git tag v1.004
git push --tags
```

---

## How the scraper works

**Which event it targets:** before launching the browser, the scraper picks the *soonest configured festival that hasn't happened yet* (a year whose `twicketsUrl` is set and whose `festival.date` is still in the future, within 2 years). A specific `--year` overrides this. If no configured festival is currently upcoming — e.g. this year's is over and next year isn't on sale yet — it logs an off-season message and **exits 0** without scraping. This is why post-festival runs go green instead of failing on a dead event page.

1. Launches a headless Chromium browser (via Playwright — cached between runs, ~2 min total)
2. Navigates to the Twickets event page
3. Dismisses the cookie banner
4. Clicks "Show more" until all listings are visible
5. Extracts: price, quantity, tier name, "accepting offers" flag
6. Classifies each listing as `camping` or `non_camping` by keyword matching (see Tier classification above); excludes glamping, ferry, car park, child tickets, and other add-ons
7. Computes summary stats for all listings + separate breakdowns by camping / non-camping type
8. Infers likely sold listings vs previous snapshot — fingerprinted as `price|qty|tier`; classified as "likely sold" (all-in ≤ TM price) or "removed/relisted" (all-in > TM price)
9. Appends new snapshot to `data/snapshots.json` and `public/data/snapshots.json`, then commits

**Historical compat:** Older snapshots without a `type` field on each listing are classified
on the fly in the dashboard using the same keyword logic, so all historical data displays correctly.

**No listings means failure:** When Twickets refuses the listings request, its page still loads and shows
"0 Available" with an empty list, exactly like an empty market. The scraper therefore never saves a page with
no listings. It fails, logs the reason, and does not retry. A `marketEmpty` snapshot is saved only when listings
loaded but none was an adult weekend ticket.

**Archive vs dashboard split:** `data/snapshots.json` is the complete archive — full listings[]
data retained forever. `public/data/snapshots.json` is the Netlify-served dashboard copy — 
listings[] stripped from snapshots older than 30 days (summary stats, inferredSold, and all
metadata preserved). This keeps the dashboard payload lean (~2-3 KB/snap for older data vs
~7 KB/snap with full listings) without ever losing raw data.

---

## Adjusting scrape frequency

The primary schedule is controlled in **cron-job.org** (not in the workflow file). To change
frequency, edit the cron-job.org job schedule. Also update `RECENT_WINDOW_MS` in
`scraper/scrape.js` to be slightly under your chosen interval (currently 12 min for 15-min runs).

The GitHub Actions fallback schedule is in `.github/workflows/scrape.yml`:

```yaml
schedule:
  - cron: '0 7-21 * 3-6 *'    # Mar–Jun fallback: hourly 07:00–21:00 UTC
  - cron: '0 8 * 1-2,7-12 *'  # Off-season: once daily 08:00 UTC
```

---

## Tips for buy/sell timing

Based on typical UK festival resale patterns (all prices are all-in). **IoW 2026 is sold out —
Ticketmaster primary sales are closed. All windows below now refer to Twickets resale only.**

| Window | Buy signal | Sell signal |
|---|---|---|
| Primary sales open | Buy early bird if available | — |
| After Lineup 1 (Sep/Oct) | Wait — spike | **Best sell window** |
| Dec–Jan quiet period | **Watch for deals** | Hold |
| After Lineup 2 (Jan/Feb) | Wait — spike | Good sell window |
| After sell-out | Prices may spike — act fast on cheap listings | **Good sell window if you have spares** |
| TM transfers open (~3–4 weeks out) | Watch for new supply | Sellers with transfers in hand may list urgently |
| 6–8 weeks out | **Best buy window** (historically) | Hold |
| 2–3 weeks out | Still ok | Last chance sell |
| Final week | Last resort — prices peak | **Sell now, urgently** |

The dashboard's **Buy/Sell Signals** tab computes this automatically, comparing all-in resale
prices against the Ticketmaster reference price.

---

## Terms of use

The dashboard and its data are free for personal, non-commercial use. If you share figures or charts,
credit "IoW Festival Ticket Tracker" with a link to the site. No scraping, bulk copying or republishing
of the data without permission. Ticket listings come from Twickets and remain subject to its own terms.

This repository is public but has no open-source licence, so no right to reuse the code or data is granted.

These terms, `public/robots.txt` and the missing cross-origin header in `netlify.toml` discourage copying.
They cannot prevent it: anything the dashboard loads can still be downloaded.
