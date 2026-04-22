'use strict';

const scraperService = require('../services/scraperService');
const profileService = require('../services/profileService');
const logger = require('../config/logger');

// In-memory guard against overlapping runs. Puppeteer is heavy; running two
// at once on the same process will likely trip rate-limits or OOM the box.
let currentRun = null;

async function triggerScrape(req, res, next) {
  try {
    if (currentRun) {
      return res.status(409).json({
        error: 'scrape_already_running',
        message: 'A scrape job is already in progress. Try again when it finishes.',
      });
    }

    const {
      keywords,
      location,
      workplaceType,
      maxPages,
      personalized,
      useProfile,
      topN,
      async: isAsync,
    } = req.body || {};

    const runner = () => {
      if (personalized) {
        return scraperService.runPersonalizedScrape({ maxPages, topN });
      }
      const profile = useProfile ? profileService.loadProfile() : undefined;
      return scraperService.runScrape({ keywords, location, workplaceType, maxPages, profile });
    };

    if (isAsync) {
      currentRun = runner()
        .catch((err) => logger.error({ err: err.message }, 'Background scrape failed'))
        .finally(() => {
          currentRun = null;
        });
      return res.status(202).json({
        status: 'accepted',
        mode: personalized ? 'personalized' : 'single',
        message: 'Scrape started in background',
      });
    }

    currentRun = runner();
    const summary = await currentRun;
    currentRun = null;

    const status = summary.blocked ? 206 : 200;
    res.status(status).json(summary);
  } catch (err) {
    currentRun = null;
    next(err);
  }
}

async function getPlan(_req, res, next) {
  try {
    const profile = profileService.loadProfile();
    const plan = profileService.buildSearchPlan(profile);
    res.json({ profile: profile.name, plan });
  } catch (err) {
    next(err);
  }
}

async function getProfile(_req, res, next) {
  try {
    const profile = profileService.loadProfile();
    // Don't leak contact PII through the API.
    const { contact, ...safe } = profile;
    res.json(safe);
  } catch (err) {
    next(err);
  }
}

module.exports = { triggerScrape, getPlan, getProfile };
