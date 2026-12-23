/**
 * IoW Festival Ticket Price Scraper
 * Scrapes Twickets for adult camping resale listings and appends
 * a new snapshot to data/snapshots.json.
 *
 * Usage:
 *   node scrape.js           — full scrape, writes data
 *   node scrape.js --dry-run — scrape only, prints JSON, no file write
 *   node scrape.js --year 2027 — target a specific year's config
 */

const { chromium } = require('playwright');
const fs   = require('fs');
const path = require('path');

const ROOT        = path.join(__dirname, '..');
// events.json lives only in public/data/ — single source of truth served by Netlify
const EVENTS_FILE = path.join(ROOT, 'public', 'data', 'events.json');
const SNAPS_FILE  = path.join(ROOT, 'data', 'snapshots.json');
// public/data/snapshots.json mirrors data/snapshots.json so Netlify serves the latest
const PUBLIC_SNAPS_FILE = path.join(ROOT, 'public', 'data', 'snapshots.json');

const isDryRun = process.argv.includes('--dry-run');
const yearArg  = process.argv.indexOf('--year');
const targetYear = yearArg !== -1 ? process.argv[yearArg + 1] : null;

// ── HELPERS ────────────────────────────────────────────────────────────────

function daysBetween(d1, d2) {
  return Math.ceil((new Date(d2) - new Date(d1)) / 86400000);
}

function isoDate() {
  return new Date().toISOString().split('T')[0];
}

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

// ── TICKET CLASSIFICATION ──────────────────────────────────────────────────
//
// Twickets uses free-text tier names, so we classify by keyword matching.
//
// Both camping and non-camping weekend tickets are tracked — they share the same
// Twickets event page and compete in the same resale pool. Both have the same
// Ticketmaster face value but the resale market often prices them differently.
//
// Entirely excluded: glamping, car parks, child tickets, ferry/coach add-ons,
// programmes, lanyards, and similar non-ticket items.
//
// Classification order matters:
//   1. Exclude junk entirely (glamping, car park, etc.)
//   2. Non-camping keywords first (before camping check, as 'non-camping' contains 'camping')
//   3. Camping keywords
//   4. Bare 'general admission' — no camping qualifier, treated as non_camping by default
//      (sellers who specify camping tend to say so explicitly; plain GA is ambiguous but
//      more likely non-camping. Captured rather than excluded so price data isn't lost.)

const NON_CAMPING_KEYWORDS = ['non-camping', 'non camping', 'noncamping', 'no camping', 'non camp', 'not camping'];
const CAMPING_KEYWORDS     = ['camping', 'camp'];
const GENERAL_ADMISSION_KW = ['general admission', 'general admit'];
// Non-ticket items and add-ons that must never count as a standalone weekend ticket.
// 'campervan', 'infant', 'nature calls' (campsite facilities pass) and 'facilities' were
// added Jun 2026 after these slipped through as "camping" and skewed the stats — e.g.
// "Campervan with Power" (a pitch pass) and "1x adult, 1x Infant camping" (a bundle).
const EXCLUDE_KEYWORDS     = ['child', 'parking', 'car park', 'glamping', 'lodge', 't-shirt',
                               'lanyard', 'programme', 'ferry', 'coach', 'bus', 'harvest moon',
                               'lakeside', 'campervan', 'infant', 'nature calls', 'facilities'];

// Price-plausibility floor (listed £, before fees). A "weekend ticket" priced below this is
// almost always a multi-item lot priced as a total (e.g. "1x Car, 1x Weekend camping" £143.75)
// or junk — not a single ticket. ~45% of 2026 face value (£368); the cheapest genuine single
// ticket all season listed at £170.20. Revisit if a future year's face value changes materially.
const MIN_PLAUSIBLE_PRICE = 168;

/**
 * Classify a tier name as 'camping', 'non_camping', or null (exclude entirely).
 * Returns null for anything that isn't a recognisable single adult weekend ticket.
 * Pass the listed price to also reject implausibly-cheap bundle/lot listings.
 */
function classifyTier(tier, price) {
  const t = tier.toLowerCase();
  if (EXCLUDE_KEYWORDS.some(k => t.includes(k))) return null;
  let type = null;
  if (NON_CAMPING_KEYWORDS.some(k => t.includes(k))) type = 'non_camping';
  else if (CAMPING_KEYWORDS.some(k => t.includes(k))) type = 'camping';
  // Plain 'General Admission' with no camping qualifier — treated as non_camping
  // (e.g. "General Admission" vs "General Admission Camping" which is caught above)
  else if (GENERAL_ADMISSION_KW.some(k => t.includes(k))) type = 'non_camping';
  // Price-plausibility guard: an implausibly cheap "weekend ticket" is a bundle/lot, not a ticket.
  if (type && price != null && +price < MIN_PLAUSIBLE_PRICE) return null;
  return type; // null = unrecognised/excluded — exclude rather than misclassify
}

// ── SCRAPER ────────────────────────────────────────────────────────────────

async function scrape(eventConfig) {
  const { twicketsUrl, festival } = eventConfig;

  if (!twicketsUrl) {
    throw new Error('No twicketsUrl configured for this year. Update events.json when tickets go on sale.');
  }

  log(`Launching browser...`);
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
    ]
  });

  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 900 },
    locale: 'en-GB',
  });

  // Dismiss cookie banner automatically
  context.on('page', async page => {
    page.on('dialog', async dialog => { await dialog.dismiss(); });
  });

  const page = await context.newPage();

  // When Twickets refuses the listings request, the page still renders normally with
  // "0 Available" and an empty list. Its only sign is this console error (seen 23 Dec 2026,
  // when a phone showed 15 tickets on the same page).
  let listingsRefused = false;
  page.on('console', msg => {
    if (/failed to (fetch|load) listings/i.test(msg.text())) listingsRefused = true;
  });

  try {
    log(`Navigating to ${twicketsUrl}`);
    await page.goto(twicketsUrl, { waitUntil: 'networkidle', timeout: 30000 });

    // Dismiss cookie consent if present
    try {
      await page.click('button:has-text("Allow all")', { timeout: 5000 });
      await page.waitForTimeout(1000);
      log('Cookie banner dismissed');
    } catch {
      log('No cookie banner found (or already dismissed)');
    }

    // Wait for the listings container, then for at least one listing. No listings is always a
    // failure: a refused page looks the same as an empty market, so "empty" can't be confirmed
    // and must not be saved as a snapshot.
    try {
      // 'attached', not the default 'visible': an empty list has zero height, so it never counts as visible
      await page.waitForSelector('#tws_ticket-list', { state: 'attached', timeout: 15000 });
    } catch {
      throw new Error('Listings container #tws_ticket-list not found — Twickets DOM may have changed or the event page is unavailable.');
    }
    const hasListings = await page.waitForSelector('#tws_ticket-list > li', { timeout: 5000 })
      .then(() => true).catch(() => false);
    if (!hasListings) {
      const err = new Error(listingsRefused
        ? 'Twickets refused the listings request (probably bot protection). The "0 Available" on the page is not real.'
        : 'Page shows no listings, and an empty market cannot be told apart from a blocked page. Check the event page by hand.');
      err.noRetry = true; // repeating the request will not help, and adds load on a site that said no
      throw err;
    }
    log('Listings loaded');

    // Click "Show more" until all listings are visible
    let loadMoreClicks = 0;
    while (true) {
      const loadMoreBtn = page.locator('button:has-text("Show more")');
      const isVisible = await loadMoreBtn.isVisible().catch(() => false);
      if (!isVisible) break;
      await loadMoreBtn.click();
      await page.waitForTimeout(2000);
      loadMoreClicks++;
      log(`Loaded more... (${loadMoreClicks} clicks)`);
      if (loadMoreClicks > 20) { log('Safety limit reached on Load More'); break; } // safety cap
    }

    // Extract listings
    const listings = await page.evaluate(() => {
      // Twickets redesigned their DOM in May 2026:
      //   Old: #list > li  →  New: #tws_ticket-list > li
      //   Old: .inline-block.no-of-ticket-summary (qty + price in one string)
      //   New: .tw-ticket-title (qty), .tw-ticket-price-amount (price), .tw-ticket-price-unit (/ticket or /total)
      //   Old: .tier-name  →  New: .tw-ticket-description (falls back to .tw-ticket-subtitle)
      //   Old: .price-declaration  →  New: .tw-badge-gray-sm
      //   Old: .make-offer-available[hidden]  →  New: .tw-badge-offers-sm (presence = offers available)
      const items = document.querySelectorAll('#tws_ticket-list > li');
      const results = [];
      items.forEach(li => {
        const titleEl         = li.querySelector('.tw-ticket-title');
        const descEl          = li.querySelector('.tw-ticket-description');
        const subtitleEl      = li.querySelector('.tw-ticket-subtitle');
        const priceAmountEl   = li.querySelector('.tw-ticket-price-amount');
        const priceUnitEl     = li.querySelector('.tw-ticket-price-unit');
        const priceDeclarationEl = li.querySelector('.tw-badge-gray-sm');
        const offersEl        = li.querySelector('.tw-badge-offers-sm');

        const titleText   = titleEl       ? titleEl.innerText.trim() : '';
        // Tier: prefer the free-text description field; fall back to subtitle
        const tierText    = (descEl && descEl.innerText.trim())
                              ? descEl.innerText.trim()
                              : (subtitleEl ? subtitleEl.innerText.trim() : '');
        const priceDecl   = priceDeclarationEl ? priceDeclarationEl.innerText.trim() : '';
        const hasOffers   = !!offersEl;
        const priceUnitText = priceUnitEl ? priceUnitEl.innerText.trim() : '/ticket';

        // Parse qty from title: "2x General Admission" → 2, "4 tickets" → 4
        const qtyMatch  = titleText.match(/^(\d+)/);
        const qty       = qtyMatch ? parseInt(qtyMatch[1]) : 1;

        // Parse price
        const priceText  = priceAmountEl ? priceAmountEl.innerText.trim() : '';
        const priceMatch = priceText.match(/£([\d,]+(?:\.\d+)?)/);
        if (!priceMatch) return;

        let price = parseFloat(priceMatch[1].replace(',', ''));
        // When price is shown as /total (mixed bundles), convert to per-ticket
        if (priceUnitText === '/total' && qty > 1) {
          price = Math.round((price / qty) * 100) / 100;
        }

        results.push({
          qty,
          price,
          tier:   tierText,
          pctDeclaration: priceDecl,
          offers: hasOffers,
        });
      });
      return results;
    });

    log(`Extracted ${listings.length} total listings from page`);

    // Classify each listing — keep camping + non_camping, drop unrecognised/excluded
    const classifiedListings = listings
      .map(l => ({ ...l, type: classifyTier(l.tier, l.price) }))
      .filter(l => l.type !== null);

    const campingCount    = classifiedListings.filter(l => l.type === 'camping').length;
    const nonCampingCount = classifiedListings.filter(l => l.type === 'non_camping').length;
    const excludedCount   = listings.length - classifiedListings.length;
    log(`Classified: ${campingCount} camping, ${nonCampingCount} non-camping, ${excludedCount} excluded (glamping/add-ons/other)`);

    await browser.close();
    return classifiedListings;

  } catch (err) {
    // Log what the page actually showed, so the cause is readable in the run log
    try {
      const title = await page.title();
      const text  = (await page.innerText('body')).replace(/\s+/g, ' ').trim().slice(0, 600);
      log(`Page at failure: url=${page.url()} title="${title}" text="${text}"`);
    } catch (infoErr) {
      log(`Could not read page text: ${infoErr.message}`);
    }
    // Save a screenshot so we can see what Twickets showed on failure
    try {
      const screenshotPath = path.join(__dirname, '..', 'failure-screenshot.png');
      await page.screenshot({ path: screenshotPath, fullPage: true });
      log(`Failure screenshot saved to ${screenshotPath}`);
    } catch (ssErr) {
      log(`Could not save screenshot: ${ssErr.message}`);
    }
    await browser.close();
    throw err;
  }
}

// ── STATS ──────────────────────────────────────────────────────────────────

function statsForPrices(prices) {
  if (!prices.length) return null;
  const sorted = [...prices].sort((a, b) => a - b);
  const sum    = sorted.reduce((s, p) => s + p, 0);
  const n      = sorted.length;
  const median = n % 2 === 0
    ? (sorted[n/2 - 1] + sorted[n/2]) / 2
    : sorted[Math.floor(n/2)];
  return {
    count:  n,
    min:    sorted[0],
    max:    sorted[n - 1],
    avg:    Math.round((sum / n) * 100) / 100,
    median: Math.round(median * 100) / 100,
  };
}

function computeSummary(listings) {
  if (!listings.length) return {};
  const allPrices     = listings.map(l => l.price);
  const campPrices    = listings.filter(l => (l.type || 'camping') === 'camping').map(l => l.price);
  const nonCampPrices = listings.filter(l => l.type === 'non_camping').map(l => l.price);
  const overall       = statsForPrices(allPrices);
  return {
    ...overall,                                    // top-level stats = all listings (backward compat)
    camping:    statsForPrices(campPrices),         // camping-specific breakdown
    nonCamping: statsForPrices(nonCampPrices),      // non-camping breakdown
  };
}

// ── DISAPPEARANCE INFERENCE ────────────────────────────────────────────────

function fingerprint(l) {
  return `${l.price}|${l.qty}|${l.tier}`;
}

function inferSold(prevSnap, currSnap) {
  if (!prevSnap) return [];
  const prevFps  = prevSnap.listings.map(fingerprint);
  const currFps  = new Set(currSnap.listings.map(fingerprint));
  const fpCounts = {};
  prevFps.forEach(fp => fpCounts[fp] = (fpCounts[fp] || 0) + 1);

  const sold = [];
  const seen = {};
  prevSnap.listings.forEach(l => {
    const fp = fingerprint(l);
    seen[fp] = (seen[fp] || 0) + 1;
    if (!currFps.has(fp) && seen[fp] === 1) {
      sold.push({
        appearedDate:     prevSnap.date,
        disappearedDate:  currSnap.date,
        daysListed:       daysBetween(prevSnap.date, currSnap.date),
        price:            l.price,
        qty:              l.qty,
        tier:             l.tier,
        offersAccepted:   l.offers,
        confidence:       fpCounts[fp] === 1 ? 'high' : 'low',
        note: l.offers
          ? 'Accepting Offers — actual sold price may be lower than listed'
          : null,
      });
    }
  });
  return sold;
}

// ── MAIN ───────────────────────────────────────────────────────────────────

async function main() {
  // Load config
  const events = JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf8'));
  const snapsData = JSON.parse(fs.readFileSync(SNAPS_FILE, 'utf8'));

  // Determine which year to scrape.
  // Pick the soonest festival that is (a) configured with a twicketsUrl and
  // (b) not yet past, ignoring the calendar year (BACKLOG #6). The old logic
  // used new Date().getFullYear(), which kept targeting a finished festival
  // post-event (→ scrape a dead/empty page → fail every run) and would never
  // advance to next year until January. A specific --year still overrides.
  const today = isoDate();
  let year = targetYear;
  if (!year) {
    const candidates = Object.keys(events.years)
      .filter(y => events.years[y] && events.years[y].twicketsUrl)      // must be on sale / configured
      .map(y => ({ y, d: daysBetween(today, events.years[y].festival.date) }))
      .filter(c => c.d >= 0 && c.d <= 730)                              // upcoming, within 2 years
      .sort((a, b) => a.d - b.d);                                       // soonest first
    if (candidates.length === 0) {
      log('Off-season: no configured festival is currently upcoming (all past or not yet on sale). Nothing to scrape — exiting cleanly.');
      process.exit(0);
    }
    year = candidates[0].y;
  }
  const eventConfig = events.years[year];

  if (!eventConfig) {
    throw new Error(`No config found for year ${year}. Add it to public/data/events.json.`);
  }
  if (!eventConfig.twicketsUrl) {
    log(`Festival ${year} has no twicketsUrl configured yet (not on sale). Nothing to scrape — exiting cleanly.`);
    process.exit(0);
  }

  const daysToFest  = daysBetween(today, eventConfig.festival.date);

  // Defensive guards (mainly for an explicit --year): skip past / too-distant festivals.
  if (daysToFest < -7) {
    log(`Festival ${year} is in the past (${daysToFest}d ago). Nothing to scrape.`);
    process.exit(0);
  }
  if (daysToFest > 730) {
    log(`Festival ${year} is ${daysToFest} days away — too far to track yet.`);
    process.exit(0);
  }

  // Skip if we already have a snapshot within the last 12 minutes
  // (prevents accidental double-runs while allowing the 15-min cron schedule through)
  const RECENT_WINDOW_MS = 12 * 60 * 1000;
  const recentSnap = snapsData.snapshots.find(s => {
    if (s.year !== year) return false;
    const snapTime = new Date(s.timestamp).getTime();
    return (Date.now() - snapTime) < RECENT_WINDOW_MS;
  });
  if (recentSnap && !isDryRun) {
    log(`Already have a snapshot within the last 12 min (${recentSnap.timestamp}). Skipping.`);
    process.exit(0);
  }

  log(`Scraping year ${year}, ${daysToFest} days to festival...`);

  // Retry up to 3 times — Twickets occasionally times out or returns a slow page
  let listings;
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      listings = await scrape(eventConfig);
      break; // success — exit retry loop
    } catch (err) {
      log(`Scrape attempt ${attempt}/${MAX_ATTEMPTS} failed: ${err.message}`);
      if (err.noRetry) {
        log('Not retrying — exiting with failure. No snapshot saved.');
        process.exit(1);
      }
      if (attempt === MAX_ATTEMPTS) {
        log('All attempts exhausted — exiting with failure.');
        process.exit(1);
      }
      const waitSec = attempt * 15;
      log(`Waiting ${waitSec}s before retry...`);
      await new Promise(r => setTimeout(r, waitSec * 1000));
    }
  }

  // Build snapshot — write even when listings is empty so we have a complete record.
  // An empty snapshot tells us the market was dry at this hour, which is useful data.
  if (!listings.length) {
    log('No adult weekend listings found — market may be empty or page structure may have changed.');
  }

  const prevSnap   = snapsData.snapshots
    .filter(s => s.year === year)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0] || null;

  const newSnap = {
    year,
    date:          today,
    timestamp:     new Date().toISOString(),
    daysToFestival: daysToFest,
    source:        'automated',
    listings,
    summary:       computeSummary(listings),
    inferredSold:  inferSold(prevSnap, { date: today, listings }),
    ...(listings.length === 0 && { marketEmpty: true }),
  };

  if (newSnap.summary.count) {
    const c = newSnap.summary.camping;
    const n = newSnap.summary.nonCamping;
    log(`Summary: ${newSnap.summary.count} total listings`);
    if (c) log(`  Camping    (${c.count}): min £${c.min}, avg £${c.avg}, max £${c.max}`);
    if (n) log(`  Non-camping(${n.count}): min £${n.min}, avg £${n.avg}, max £${n.max}`);
  } else {
    log('Summary: 0 adult weekend listings (market empty snapshot written)');
  }
  if (newSnap.inferredSold.length) {
    log(`Inferred ${newSnap.inferredSold.length} likely sold since last snapshot:`);
    newSnap.inferredSold.forEach(s => log(`  • £${s.price} x${s.qty} (${s.tier}) — confidence: ${s.confidence}`));
  }

  if (isDryRun) {
    log('DRY RUN — not writing to file');
    console.log(JSON.stringify(newSnap, null, 2));
    process.exit(0);
  }

  // Append snapshot to the archive (data/snapshots.json — full fidelity, never pruned)
  snapsData.meta.lastUpdated = today;
  snapsData.snapshots.push(newSnap);
  fs.writeFileSync(SNAPS_FILE, JSON.stringify(snapsData, null, 2), 'utf8');
  log(`✅ Archive written to ${SNAPS_FILE} (full listings retained)`);

  // ── DASHBOARD-OPTIMISED COPY (public/data/snapshots.json) ─────────────────
  // Strip listings[] from snapshots older than 30 days before writing the public
  // copy. Summary stats, inferredSold, and all metadata are preserved — only the
  // raw per-listing arrays are omitted. The dashboard only needs listings for the
  // latest snapshot; all charts and history views use summary data.
  //
  // data/snapshots.json  = complete archive (full fidelity, stays in git)
  // public/data/snapshots.json = lean dashboard copy (served by Netlify)
  const ARCHIVE_DAYS = 30;
  let stripped = 0;
  const publicSnaps = {
    ...snapsData,
    snapshots: snapsData.snapshots.map(s => {
      if (s.listings && s.listings.length > 0 && daysBetween(s.date, today) > ARCHIVE_DAYS) {
        const { listings, ...rest } = s;
        stripped++;
        return rest;
      }
      return s;
    }),
  };
  if (stripped > 0) log(`Dashboard copy: stripped listings[] from ${stripped} snapshots older than ${ARCHIVE_DAYS} days`);
  fs.writeFileSync(PUBLIC_SNAPS_FILE, JSON.stringify(publicSnaps, null, 2), 'utf8');
  log(`✅ Dashboard copy written to ${PUBLIC_SNAPS_FILE}`);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
