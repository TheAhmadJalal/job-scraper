'use strict';

const logger = require('../config/logger');
const config = require('../config');
const { launchBrowser, newStealthPage } = require('../utils/browser');
const { randomDelay } = require('../utils/delay');
const { withRetry } = require('../utils/retry');
const { BlockedError } = require('../utils/errors');

// LinkedIn exposes a public guest endpoint that returns a plain HTML fragment
// of job cards — no login, no authwall, stable markup. This is the endpoint
// to scrape. The pretty URL `www.linkedin.com/jobs/search` increasingly
// redirects anonymous traffic to /authwall, so we avoid it entirely.
const GUEST_API_URL = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
const RESULTS_PER_PAGE = 25; // The guest endpoint returns 25 cards per call.

// URL-path markers that indicate LinkedIn redirected us to a gate. We stop on these.
// Note: we check path-only to avoid false positives from query strings that happen
// to contain "captcha" etc.
const BLOCK_PATHS = ['/checkpoint/challenge', '/authwall', '/uas/login'];

// LinkedIn's workplace-type filter. Values are stable across their API surface:
//   1 = On-site, 2 = Remote, 3 = Hybrid. Multiple values join with commas
//   (e.g. "2,3" = remote or hybrid). LinkedIn ignores "Remote" as a location
//   string — the only way to actually filter for remote jobs is f_WT=2.
const WORKPLACE_TYPE = { onsite: '1', remote: '2', hybrid: '3' };

function resolveWorkplaceType(value) {
  if (!value) return undefined;
  if (Array.isArray(value)) return value.map(resolveWorkplaceType).filter(Boolean).join(',');
  const v = String(value).toLowerCase().trim();
  if (WORKPLACE_TYPE[v]) return WORKPLACE_TYPE[v];
  if (/^[123](,[123])*$/.test(v)) return v; // already encoded
  return undefined;
}

function buildSearchUrl({ keywords, location, start = 0, workplaceType }) {
  const params = new URLSearchParams();
  if (keywords) params.set('keywords', keywords);
  if (location) params.set('location', location);
  const wt = resolveWorkplaceType(workplaceType);
  if (wt) params.set('f_WT', wt);
  params.set('start', String(start));
  return `${GUEST_API_URL}?${params.toString()}`;
}

// Detect CAPTCHA / authwall / bot-check in the current page. Returns a reason
// string if blocked, otherwise null.
//
// Important: we deliberately DO NOT treat the mere presence of a sign-in form
// as a block. LinkedIn embeds sign-in markup at the top of most public pages
// even when job results are rendered below. Only a redirect to a gate path,
// an HTTP 4xx/5xx response, or explicit challenge text counts as a block.
async function detectBlock(page, response) {
  const urlObj = new URL(page.url());
  const pathname = urlObj.pathname.toLowerCase();
  for (const marker of BLOCK_PATHS) {
    if (pathname.startsWith(marker)) {
      return `Redirected to block path (${marker})`;
    }
  }

  // 429 / 403 from the guest endpoint => rate-limited or blocked.
  if (response && (response.status() === 429 || response.status() === 403)) {
    return `HTTP ${response.status()} from LinkedIn`;
  }

  const textReason = await page.evaluate(() => {
    const text = document.body ? document.body.innerText.toLowerCase() : '';
    const markers = [
      'security verification',
      'verify you are human',
      'unusual activity',
      'please complete this captcha',
      'are you a robot',
      'let us know you are not a robot',
    ];
    return markers.find((m) => text.includes(m)) || null;
  });
  if (textReason) return `Page text indicates block: "${textReason}"`;

  return null;
}

async function assertNotBlocked(page, response) {
  const reason = await detectBlock(page, response);
  if (reason) {
    throw new BlockedError('LinkedIn blocked the scraper', { reason, url: page.url() });
  }
}

// Parse the jobs rendered in the guest-endpoint HTML fragment. LinkedIn may
// change this markup occasionally — if extraction returns zero with no block
// signal, these selectors are the first thing to re-check.
async function extractJobs(page) {
  return page.evaluate(() => {
    // The guest endpoint returns a bare list of <li> elements, each wrapping
    // a `.base-card`. Anchor on the job link and walk up to the nearest card
    // container — this sidesteps selector drift in the outer wrapper markup.
    const links = Array.from(
      document.querySelectorAll('a.base-card__full-link, a[href*="/jobs/view/"]')
    );
    const cards = Array.from(
      new Set(
        links
          .map((link) => link.closest('div.base-card') || link.closest('li') || link.parentElement)
          .filter(Boolean)
      )
    );

    const pickText = (el, selector) => {
      const node = el.querySelector(selector);
      return node ? node.innerText.trim().replace(/\s+/g, ' ') : '';
    };
    const pickAttr = (el, selector, attr) => {
      const node = el.querySelector(selector);
      return node ? node.getAttribute(attr) || '' : '';
    };

    return cards
      .map((card) => {
        const titleEl =
          card.querySelector('h3.base-search-card__title') ||
          card.querySelector('.base-search-card__title') ||
          card.querySelector('a.job-card-list__title');
        const linkEl =
          card.querySelector('a.base-card__full-link') ||
          card.querySelector('a.job-card-list__title') ||
          card.querySelector('a[href*="/jobs/view/"]');

        const title = titleEl ? titleEl.innerText.trim() : '';
        const url = linkEl ? linkEl.href : '';
        const company = pickText(card, '.base-search-card__subtitle, h4.base-search-card__subtitle');
        const location = pickText(card, '.job-search-card__location');
        const postedDate = pickText(card, 'time');
        const postedAt = pickAttr(card, 'time', 'datetime');

        return { title, company, location, url, postedDate, postedAt };
      })
      .filter((j) => j.title && j.url);
  });
}

// Extract LinkedIn's numeric job id from any of the URL shapes they use.
function extractExternalId(url) {
  if (!url) return null;
  const patterns = [/\/jobs\/view\/(\d+)/, /currentJobId=(\d+)/, /-(\d{6,})(?:\?|$)/];
  for (const re of patterns) {
    const m = url.match(re);
    if (m) return m[1];
  }
  return null;
}

function normalizeJob(raw, keyword) {
  const externalId = extractExternalId(raw.url);
  if (!externalId) return null;
  return {
    externalId,
    title: raw.title,
    company: raw.company || '',
    location: raw.location || '',
    url: raw.url.split('?')[0],
    postedDate: raw.postedDate || '',
    postedAt: raw.postedAt ? new Date(raw.postedAt) : null,
    keyword,
    source: 'linkedin',
    scrapedAt: new Date(),
  };
}

async function gotoPage(page, url) {
  return withRetry(
    async () => {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (resp && resp.status() >= 400) {
        throw new Error(`HTTP ${resp.status()} for ${url}`);
      }
      return resp;
    },
    {
      retries: config.scraper.maxRetries,
      baseDelayMs: 2000,
      label: 'goto',
      // BlockedError is caught outside; here we only guard navigation errors.
      shouldRetry: (err) => !(err instanceof BlockedError),
    }
  );
}

/**
 * Scrape LinkedIn job search results.
 *
 * @param {object} opts
 * @param {string} opts.keywords        e.g. "Node.js developer"
 * @param {string} [opts.location]      LinkedIn geography (e.g. "Lahore, Pakistan"). Leave empty for worldwide.
 * @param {string|string[]} [opts.workplaceType]  'remote' | 'hybrid' | 'onsite' | combinations (array).
 * @param {number} [opts.maxPages]      number of 25-result pages to traverse
 * @param {(batch: object[]) => Promise<void|{stop?: boolean}>} [opts.onBatch]
 *   Invoked after each page. Return `{ stop: true }` to early-exit — used by
 *   the personalized orchestrator when every job on a page is already stored.
 * @returns {Promise<{ jobs: object[], pagesScraped: number, blocked: boolean, reason?: string, stoppedEarly?: boolean }>}
 */
async function scrapeLinkedInJobs({
  keywords,
  location,
  workplaceType,
  maxPages = config.scraper.maxPages,
  onBatch,
} = {}) {
  if (!keywords || !keywords.trim()) {
    throw new Error('keywords is required');
  }

  const { browser, userAgent } = await launchBrowser();
  const results = [];
  let pagesScraped = 0;
  let blocked = false;
  let blockReason;
  let stoppedEarly = false;

  try {
    const page = await newStealthPage(browser, userAgent);

    for (let i = 0; i < maxPages; i++) {
      const start = i * RESULTS_PER_PAGE;
      const url = buildSearchUrl({ keywords, location, start, workplaceType });
      logger.info({ page: i + 1, start, workplaceType, url }, 'Navigating to search page');

      let response;
      try {
        response = await gotoPage(page, url);
      } catch (err) {
        logger.error({ err: err.message, page: i + 1 }, 'Navigation failed, aborting run');
        break;
      }

      // Brief settle delay before inspecting the DOM.
      await randomDelay(500, 1500);

      try {
        await assertNotBlocked(page, response);
      } catch (err) {
        if (err instanceof BlockedError) {
          blocked = true;
          blockReason = err.reason;
          logger.warn({ reason: err.reason, url: err.url }, 'Blocked by LinkedIn — stopping');
          break;
        }
        throw err;
      }

      const rawJobs = await extractJobs(page);
      const normalized = rawJobs
        .map((j) => normalizeJob(j, keywords))
        .filter(Boolean);

      logger.info(
        {
          page: i + 1,
          rawCount: rawJobs.length,
          normalizedCount: normalized.length,
          droppedDuringNormalize: rawJobs.length - normalized.length,
        },
        'Extracted jobs from page'
      );

      if (normalized.length === 0) {
        // Empty page usually means we hit the end of results.
        logger.info({ page: i + 1 }, 'No jobs on page — treating as end of results');
        pagesScraped = i + 1;
        break;
      }

      results.push(...normalized);
      pagesScraped = i + 1;

      if (typeof onBatch === 'function') {
        try {
          const signal = await onBatch(normalized);
          if (signal && signal.stop) {
            stoppedEarly = true;
            logger.info({ page: i + 1 }, 'onBatch signaled stop — ending run early');
            break;
          }
        } catch (err) {
          logger.error({ err: err.message }, 'onBatch callback failed');
        }
      }

      // Human-ish pause between pages.
      await randomDelay();
    }
  } finally {
    await browser.close().catch((err) => logger.warn({ err: err.message }, 'browser.close failed'));
  }

  return { jobs: results, pagesScraped, blocked, reason: blockReason, stoppedEarly };
}

module.exports = {
  scrapeLinkedInJobs,
  // Exported for tests:
  _internals: { buildSearchUrl, extractExternalId, normalizeJob },
};
