'use strict';

const { scrapeLinkedInJobs } = require('../scrapers/linkedinScraper');
const jobService = require('./jobService');
const profileService = require('./profileService');
const logger = require('../config/logger');
const config = require('../config');
const { randomDelay } = require('../utils/delay');

/**
 * Single-query run. Writes fresh jobs only (skips known externalIds),
 * attaches matchScore + matchedSkills when a profile is supplied, and
 * early-exits as soon as a full page contains zero new jobs.
 */
async function runScrape({ keywords, location, workplaceType, maxPages, profile } = {}) {
  const effectiveKeywords = keywords || config.scraper.keywords;
  const effectiveLocation = location !== undefined ? location : config.scraper.location;
  const effectiveMaxPages = maxPages || config.scraper.maxPages;

  const startedAt = Date.now();
  logger.info(
    {
      keywords: effectiveKeywords,
      location: effectiveLocation || '(worldwide)',
      workplaceType: workplaceType || '(any)',
      maxPages: effectiveMaxPages,
    },
    'Starting scrape run'
  );

  let inserted = 0;
  let skipped = 0;
  let filteredOut = 0;
  let total = 0;

  const result = await scrapeLinkedInJobs({
    keywords: effectiveKeywords,
    location: effectiveLocation,
    workplaceType,
    maxPages: effectiveMaxPages,
    onBatch: async (batch) => {
      // Optional profile-based scoring + filtering.
      let enriched = batch;
      const reasonTally = {};
      if (profile) {
        enriched = [];
        for (const job of batch) {
          const relevance = profileService.isJobRelevant(job, profile);
          if (!relevance.relevant) {
            filteredOut += 1;
            reasonTally[relevance.reason] = (reasonTally[relevance.reason] || 0) + 1;
            logger.debug(
              { title: job.title, location: job.location, reason: relevance.reason },
              'Filtered out irrelevant job'
            );
            continue;
          }
          const { score, matchedSkills } = profileService.scoreJob(job, profile);
          enriched.push({ ...job, matchScore: score, matchedSkills });
        }
        logger.info(
          { received: batch.length, kept: enriched.length, rejected: batch.length - enriched.length, reasons: reasonTally },
          'Relevance filter applied'
        );
      }

      if (enriched.length === 0) return;

      const res = await jobService.insertNew(enriched);
      inserted += res.inserted;
      skipped += res.skipped;
      total += res.total;

      // If the entire batch was skipped, we've caught up with the tail of
      // previously-stored results — no point scraping further pages.
      if (res.total > 0 && res.inserted === 0) {
        return { stop: true };
      }
    },
  });

  const durationMs = Date.now() - startedAt;
  const summary = {
    keywords: effectiveKeywords,
    location: effectiveLocation,
    workplaceType: workplaceType || null,
    pagesScraped: result.pagesScraped,
    jobsFound: result.jobs.length,
    inserted,
    skipped,
    filteredOut,
    persisted: total,
    blocked: result.blocked,
    blockReason: result.reason,
    stoppedEarly: !!result.stoppedEarly,
    durationMs,
  };

  logger.info(summary, 'Scrape run finished');
  return summary;
}

/**
 * Multi-query personalized run. Uses the profile to build a ranked search plan
 * and walks through it, stopping early if LinkedIn starts blocking us.
 */
async function runPersonalizedScrape({ maxPages, topN, pauseBetweenQueries = true } = {}) {
  const profile = profileService.loadProfile();
  const plan = profileService.buildSearchPlan(profile, { maxPages, topN });

  logger.info(
    {
      profile: profile.name,
      queries: plan.length,
      plan: plan.map((p) => {
        const where = p.workplaceType === 'remote' ? 'Remote (worldwide)' : p.location || 'anywhere';
        return `${p.keywords} @ ${where}`;
      }),
    },
    'Starting personalized scrape run'
  );

  const startedAt = Date.now();
  const perQuery = [];
  const totals = { inserted: 0, skipped: 0, filteredOut: 0, jobsFound: 0 };
  let blocked = false;
  let blockReason;

  for (let i = 0; i < plan.length; i++) {
    const q = plan[i];
    logger.info({ step: i + 1, of: plan.length, ...q }, 'Running personalized query');

    const summary = await runScrape({ ...q, profile });
    perQuery.push(summary);
    totals.inserted += summary.inserted;
    totals.skipped += summary.skipped;
    totals.filteredOut += summary.filteredOut;
    totals.jobsFound += summary.jobsFound;

    if (summary.blocked) {
      blocked = true;
      blockReason = summary.blockReason;
      logger.warn({ step: i + 1, reason: summary.blockReason }, 'Blocked — aborting remaining queries');
      break;
    }

    // Inter-query pause: longer than inter-page, to not look like a script
    // rapid-firing searches. Only when there's another query left.
    if (pauseBetweenQueries && i < plan.length - 1) {
      await randomDelay(4000, 8000);
    }
  }

  return {
    profile: profile.name,
    queries: plan.length,
    ...totals,
    blocked,
    blockReason,
    durationMs: Date.now() - startedAt,
    perQuery,
  };
}

module.exports = { runScrape, runPersonalizedScrape };
