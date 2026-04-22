# LinkedIn Job Scraper

A production-ready Node.js scraper for LinkedIn public job search results.
Uses Puppeteer (with stealth), stores normalized, deduplicated listings in MongoDB,
and exposes both a CLI and an optional Express REST API.

> ⚠️ **Ethical / legal notice.** LinkedIn's Terms of Service prohibit automated
> scraping of their site. This project is published as an educational reference
> for building resilient scrapers (Puppeteer, anti-blocking patterns,
> orchestration, persistence). **You are responsible for how you run it.** The
> scraper refuses to bypass CAPTCHAs or auth walls — when a block is detected,
> it logs the reason and stops. Prefer the official
> [LinkedIn Jobs API](https://learn.microsoft.com/en-us/linkedin/) for any
> commercial or production use case.

---

## Features

- Keyword + location search on LinkedIn's public jobs endpoint
- Pagination via LinkedIn's `start=` offset (25 results per page)
- Headless or headed browser (env-switchable)
- Rotating user-agents + `puppeteer-extra-plugin-stealth` fingerprint reduction
- Random delays between navigations and scrolls
- CAPTCHA / auth-wall / bot-check detection — stops safely, never attempts to solve
- MongoDB persistence with **insert-only deduplication** by LinkedIn job id (known jobs are skipped, not rewritten)
- Early-exit when a page contains zero new jobs
- Retries with exponential backoff on transient navigation errors
- **Profile-driven personalized search** — feed in a resume-derived JSON, generate a ranked query plan, and score matches by skill overlap
- CLI + REST API surface
- Structured logging (Pino)

## Project Structure

```
src/
├── app.js                  Express app factory
├── server.js               HTTP entry point
├── cli.js                  CLI entry point (commander)
├── config/
│   ├── index.js            Env loading + defaults
│   ├── logger.js           Pino logger
│   └── database.js         Mongoose connection
├── controllers/
│   ├── jobController.js    GET /api/jobs, /api/jobs/stats
│   └── scraperController.js POST /api/scrape
├── middleware/
│   └── errorHandler.js     404 + error middleware
├── models/
│   └── Job.js              Mongoose schema (unique externalId)
├── routes/
│   └── index.js            Express router
├── scrapers/
│   └── linkedinScraper.js  Puppeteer scraper + block detection
├── services/
│   ├── jobService.js       Upsert / query jobs
│   └── scraperService.js   Orchestrator (scraper → service)
└── utils/
    ├── browser.js          Puppeteer launcher (stealth)
    ├── delay.js            Random delays
    ├── errors.js           BlockedError
    ├── retry.js            withRetry()
    └── userAgents.js       Rotating UA pool
```

## Requirements

- Node.js 20+
- MongoDB 6+ (local or remote)
- A desktop OS that can run Chromium (Puppeteer downloads it on install)

## Setup

```bash
git clone <your-repo-url>
cd scarper
npm install
cp .env.example .env
# edit .env — at minimum set MONGODB_URI
```

### Environment variables

| Variable                  | Default                                       | Notes                                      |
| ------------------------- | --------------------------------------------- | ------------------------------------------ |
| `PORT`                    | `3000`                                        | REST API port                              |
| `NODE_ENV`                | `development`                                 | `production` disables pretty logs          |
| `LOG_LEVEL`               | `info`                                        | `trace` / `debug` / `info` / `warn` / etc. |
| `MONGODB_URI`             | `mongodb://127.0.0.1:27017/linkedin_jobs`     |                                            |
| `HEADLESS`                | `true`                                        | `false` opens a visible browser            |
| `SEARCH_KEYWORDS`         | `Node.js developer`                           | Default keywords for CLI / API             |
| `SEARCH_LOCATION`         | _(empty)_                                     | e.g. `Remote`, `Berlin`                    |
| `MAX_PAGES`               | `5`                                           | Pages × 25 jobs                            |
| `MIN_DELAY_MS`            | `1500`                                        | Min inter-action delay                     |
| `MAX_DELAY_MS`            | `4000`                                        | Max inter-action delay                     |
| `MAX_RETRIES`             | `2`                                           | Retries for transient nav errors           |
| `PUPPETEER_EXECUTABLE_PATH` | _(empty)_                                   | Use system Chromium if set                 |

## Usage

### CLI

```bash
# Uses SEARCH_KEYWORDS / SEARCH_LOCATION / MAX_PAGES from .env
npm run scrape

# Override per invocation
node src/cli.js scrape --keywords "Senior Node.js" --location "Remote" --max-pages 3 --headless false
```

Exit codes:

- `0` — success
- `1` — unexpected error
- `2` — blocked (CAPTCHA / auth wall detected)

### REST API

```bash
npm start         # production
npm run dev       # watch mode
```

Endpoints (prefixed with `/api`):

| Method | Path                | Description                                                                              |
| ------ | ------------------- | ---------------------------------------------------------------------------------------- |
| GET    | `/health`           | Liveness check                                                                           |
| POST   | `/scrape`           | Trigger a scrape. Body: `{keywords, location, maxPages, personalized, useProfile, topN, async}`. |
| GET    | `/scrape/plan`      | Show the personalized search plan that would run                                         |
| GET    | `/profile`          | Show the loaded profile (PII redacted)                                                   |
| GET    | `/jobs`             | List stored jobs — supports `keyword`, `company`, `minMatchScore`, `sort=match`, `limit`, `skip` |
| GET    | `/jobs/stats`       | Count of stored jobs                                                                     |

Trigger a scrape:

```bash
# Remote worldwide — note: use workplaceType, NOT location="Remote"
curl -X POST http://localhost:3000/api/scrape \
  -H 'content-type: application/json' \
  -d '{"keywords":"Node.js developer","workplaceType":"remote","maxPages":2}'

# Local to a city
curl -X POST http://localhost:3000/api/scrape \
  -H 'content-type: application/json' \
  -d '{"keywords":"Node.js developer","location":"Lahore, Pakistan","maxPages":2}'
```

> ⚠️ LinkedIn silently ignores `location: "Remote"` — "Remote" isn't a
> geography. The only way to filter for remote roles is `workplaceType:
> "remote"` (which translates to `f_WT=2` on LinkedIn's side). Accepts
> `"remote"`, `"hybrid"`, `"onsite"`, or an array like `["remote","hybrid"]`.

Fire-and-forget (returns 202 immediately):

```bash
curl -X POST http://localhost:3000/api/scrape \
  -H 'content-type: application/json' \
  -d '{"keywords":"React engineer","async":true}'
```

Personalized sweep using `data/profile.json`:

```bash
curl -X POST http://localhost:3000/api/scrape \
  -H 'content-type: application/json' \
  -d '{"personalized":true,"async":true}'
```

Browse results:

```bash
curl 'http://localhost:3000/api/jobs?keyword=Node.js%20developer&limit=20'
curl 'http://localhost:3000/api/jobs/stats'
```

A scrape that is blocked mid-run returns HTTP `206` with a summary that
includes `blocked: true` and `blockReason`.

## Personalized search

Drop a resume-derived profile at [`data/profile.json`](data/profile.json)
(there's a worked example already there). The `personalized` command:

1. Loads the profile.
2. Builds a ranked search plan: `preferredLocations × targetRoles`, capped at
   `searchPreferences.topNQueries`. A `preferredLocations` entry of `"Remote"`
   is auto-translated into LinkedIn's workplace-type filter (`f_WT=2`) with
   no geo, so you actually get worldwide-remote roles instead of silently
   geo-defaulted ones.
3. Runs each query, scoring every job against your skills (`matchScore`,
   `matchedSkills`) and filtering out titles that hit any `excludedRoles` term
   (Senior/Staff/Manager/non-frontend roles, etc).
4. Writes only new jobs — known `externalId`s are skipped entirely.
5. Stops early if a whole page is already in the DB.

```bash
# Preview the plan without scraping
node src/cli.js plan

# Run the full personalized sweep
npm run scrape:personalized

# Limit the sweep
node src/cli.js personalized --top-n 4 --max-pages 2
```

List stored jobs sorted by match score:

```bash
curl 'http://localhost:3000/api/jobs?sort=match&minMatchScore=2&limit=20'
```

Tuning the profile: bump `targetRoles` for more breadth, tighten
`excludedRoles` to filter noise. Skill matching uses word boundaries — `"java"`
won't match `"javascript"`.

### Location filter

LinkedIn's guest endpoint honors the `location` param loosely — pass `Remote`
and you'll still get Mumbai, US-only, or EU-only listings mixed in. We filter
these out based on **feasibility**, not on arbitrary country blacklists:

> Can the candidate realistically work this job from where they live, or
> relocate if they've said they will?

The `locationFilter` block in [data/profile.json](data/profile.json) carries
only resume-derived facts — no per-country opinions:

```jsonc
"locationFilter": {
  "allowRemote": true,
  "residentIn": ["Pakistan", "Lahore", "Islamabad", "Karachi"],
  "canRelocateTo": []
}
```

Decision table (`workMode` is detected from the location string — `Remote` /
`Hybrid` / `On-site`, or unknown):

| Scenario                                               | Result   |
| ------------------------------------------------------ | -------- |
| Remote, no region mentioned                            | ✅ accept (worldwide-ish) |
| Remote, region mentioned, includes `residentIn`/`canRelocateTo` | ✅ accept |
| Remote, region mentioned, excludes you ("Remote, USA") | ❌ reject (restricted remote) |
| Hybrid / On-site in a place you live or can relocate   | ✅ accept |
| Hybrid / On-site anywhere else                         | ❌ reject (outside reach) |
| Mode unknown, place you live / can relocate            | ✅ accept |
| Mode unknown, anywhere else ("USA - EST Time Zone")    | ❌ reject (outside reach) |

Region detection is dynamic: the scraper knows common country / regional-bloc /
time-zone markers (`United States`, `EMEA`, `India`, `EST Time Zone`, etc) and
flags a job as geographically-restricted when it mentions any of them without
also mentioning somewhere you can be. To allow on-site roles in a new country,
add it to `canRelocateTo`. No blacklists to maintain.

### Pruning already-stored irrelevant jobs

When you tighten the filter, retroactively clean the DB:

```bash
# Preview what would be removed
node src/cli.js prune --dry-run

# Actually delete
npm run prune
```

The dry run returns a sample of affected jobs with the reason each was
flagged (`rejected-work-mode:hybrid`, `rejected-region:india`, etc) so you
can sanity-check before deleting.

## How deduplication works

Every job URL contains a numeric LinkedIn id (e.g. `…/jobs/view/3810123456`).
The scraper extracts that id into `externalId`, which has a **unique index**.
The default write path (`jobService.insertNew`):

1. Queries existing `externalId`s from the incoming batch in one round-trip.
2. Filters the batch to only brand-new jobs.
3. `insertMany({ ordered: false })` — any race-induced duplicates are rejected
   by the unique index, and the rest still land.

This means known jobs are **skipped, not rewritten** — `scrapedAt` keeps
reflecting first-seen time, not last-seen time. If you ever need the old
"update on re-scrape" behavior, `jobService.upsertMany` is still exported.

## Anti-blocking behavior

- **Random delays** between navigations, scrolls, and page transitions
  (`MIN_DELAY_MS` / `MAX_DELAY_MS`).
- **Rotating user-agent** picked per browser session from a small modern pool.
- **Stealth plugin** removes the most obvious Puppeteer fingerprints.
- **Block detection** watches for redirects to `/checkpoint/challenge`,
  `/authwall`, visible CAPTCHA text, or a sign-in form, and raises
  `BlockedError`. The run **stops immediately** — no solving is attempted.
- **Retries** apply only to transient navigation failures, never to blocks.

If you consistently get blocked, you're past the point where scraping is
appropriate. Use the official API.

## Adjusting selectors

LinkedIn's public-jobs markup changes periodically. If `extractJobs` returns
zero without a block signal, update the selectors in
[src/scrapers/linkedinScraper.js](src/scrapers/linkedinScraper.js) — they are
centralized in the `extractJobs` function.

## License

MIT
