#!/usr/bin/env node
'use strict';

const { Command } = require('commander');
const config = require('./config');
const logger = require('./config/logger');
const db = require('./config/database');
const scraperService = require('./services/scraperService');
const profileService = require('./services/profileService');
const jobService = require('./services/jobService');

const program = new Command();

program
  .name('linkedin-scraper')
  .description('Scrape LinkedIn job listings and store them in MongoDB')
  .version('1.1.0');

program
  .command('scrape', { isDefault: true })
  .description('Run a single scrape pass')
  .option('-k, --keywords <string>', 'Search keywords', config.scraper.keywords)
  .option('-l, --location <string>', 'Location filter', config.scraper.location)
  .option('-w, --workplace-type <type>', "Workplace filter: 'remote' | 'hybrid' | 'onsite' (or combined e.g. 'remote,hybrid')")
  .option('-p, --max-pages <number>', 'Max pages to scrape', String(config.scraper.maxPages))
  .option('--headless <bool>', 'Override HEADLESS env (true/false)')
  .option('--use-profile', 'Score and filter results against data/profile.json')
  .action(async (opts) => {
    if (opts.headless !== undefined) {
      config.scraper.headless = String(opts.headless).toLowerCase() === 'true';
    }

    const maxPages = Number.parseInt(opts.maxPages, 10) || config.scraper.maxPages;
    const profile = opts.useProfile ? profileService.loadProfile() : undefined;

    try {
      await db.connect();
      const workplaceType = opts.workplaceType ? opts.workplaceType.split(',').map((s) => s.trim()) : undefined;
      const summary = await scraperService.runScrape({
        keywords: opts.keywords,
        location: opts.location,
        workplaceType,
        maxPages,
        profile,
      });
      process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
      process.exitCode = summary.blocked ? 2 : 0;
    } catch (err) {
      logger.error({ err: err.message, stack: err.stack }, 'Scrape failed');
      process.exitCode = 1;
    } finally {
      await db.disconnect().catch(() => {});
    }
  });

program
  .command('personalized')
  .description('Run a profile-driven multi-query scrape using data/profile.json')
  .option('-p, --max-pages <number>', 'Max pages per query')
  .option('-n, --top-n <number>', 'Max number of queries to run')
  .option('--headless <bool>', 'Override HEADLESS env (true/false)')
  .action(async (opts) => {
    if (opts.headless !== undefined) {
      config.scraper.headless = String(opts.headless).toLowerCase() === 'true';
    }

    const maxPages = opts.maxPages ? Number.parseInt(opts.maxPages, 10) : undefined;
    const topN = opts.topN ? Number.parseInt(opts.topN, 10) : undefined;

    try {
      await db.connect();
      const summary = await scraperService.runPersonalizedScrape({ maxPages, topN });
      process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
      process.exitCode = summary.blocked ? 2 : 0;
    } catch (err) {
      logger.error({ err: err.message, stack: err.stack }, 'Personalized scrape failed');
      process.exitCode = 1;
    } finally {
      await db.disconnect().catch(() => {});
    }
  });

program
  .command('prune')
  .description('Remove stored jobs that no longer match the profile (wrong location, excluded role, etc).')
  .option('--dry-run', 'Preview which jobs would be removed, do not delete')
  .action(async (opts) => {
    try {
      await db.connect();
      const profile = profileService.loadProfile();
      const result = await jobService.pruneIrrelevant((job) => profileService.isJobRelevant(job, profile), {
        dryRun: !!opts.dryRun,
      });
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } catch (err) {
      logger.error({ err: err.message, stack: err.stack }, 'Prune failed');
      process.exitCode = 1;
    } finally {
      await db.disconnect().catch(() => {});
    }
  });

program
  .command('plan')
  .description('Print the personalized search plan without running it')
  .option('-n, --top-n <number>', 'Max queries')
  .option('-p, --max-pages <number>', 'Max pages per query')
  .action((opts) => {
    try {
      const topN = opts.topN ? Number.parseInt(opts.topN, 10) : undefined;
      const maxPages = opts.maxPages ? Number.parseInt(opts.maxPages, 10) : undefined;
      const plan = profileService.buildSearchPlan(profileService.loadProfile(), { topN, maxPages });
      process.stdout.write(JSON.stringify(plan, null, 2) + '\n');
    } catch (err) {
      logger.error({ err: err.message }, 'Could not build plan');
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv).catch((err) => {
  logger.error({ err: err.message }, 'CLI failed');
  process.exit(1);
});
