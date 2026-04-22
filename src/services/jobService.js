'use strict';

const Job = require('../models/Job');
const logger = require('../config/logger');

/**
 * Insert new jobs, skipping ones we've already stored. This is the primary
 * write path — it avoids unnecessary writes to existing docs (so `scrapedAt`
 * keeps reflecting first-seen time) and makes the dedup policy explicit.
 *
 * Flow:
 *   1. Query existing externalIds in a single round-trip.
 *   2. Filter to only brand-new jobs.
 *   3. insertMany({ ordered: false }) — if a race with another run creates a
 *      duplicate mid-flight, the unique index rejects it and we move on.
 */
async function insertNew(jobs) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return { inserted: 0, skipped: 0, total: 0 };
  }

  const externalIds = jobs.map((j) => j.externalId).filter(Boolean);
  const existing = await Job.find(
    { externalId: { $in: externalIds } },
    { externalId: 1, _id: 0 }
  ).lean();
  const existingSet = new Set(existing.map((e) => e.externalId));
  const fresh = jobs.filter((j) => !existingSet.has(j.externalId));

  if (fresh.length === 0) {
    logger.info({ total: jobs.length, skipped: jobs.length }, 'All jobs already stored — nothing to insert');
    return { inserted: 0, skipped: jobs.length, total: jobs.length };
  }

  try {
    await Job.insertMany(fresh, { ordered: false });
    const skipped = jobs.length - fresh.length;
    logger.info({ inserted: fresh.length, skipped, total: jobs.length }, 'Inserted fresh jobs');
    return { inserted: fresh.length, skipped, total: jobs.length };
  } catch (err) {
    // ordered:false bulk writes throw a BulkWriteError for any failed docs,
    // but successful inserts still happen. Use writeErrors to calculate actual inserts.
    const writeErrors = err.writeErrors || (err.result && err.result.result && err.result.result.writeErrors) || [];
    const dupCount = writeErrors.length;
    const insertedCount = Math.max(fresh.length - dupCount, 0);
    const skipped = jobs.length - insertedCount;
    logger.warn(
      { inserted: insertedCount, skipped, dupCount, total: jobs.length },
      'insertMany partially succeeded (likely a race created dup externalIds)'
    );
    return { inserted: insertedCount, skipped, total: jobs.length };
  }
}

// Kept for cases where we DO want to refresh a stored doc — e.g. a future
// "refresh details" pass. Not used by the default scrape flow.
async function upsertMany(jobs) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return { inserted: 0, updated: 0, total: 0 };
  }

  const ops = jobs.map((job) => ({
    updateOne: {
      filter: { externalId: job.externalId },
      update: { $set: job, $setOnInsert: { externalId: job.externalId } },
      upsert: true,
    },
  }));

  const res = await Job.bulkWrite(ops, { ordered: false });
  const inserted = res.upsertedCount || 0;
  const updated = res.modifiedCount || 0;
  logger.info({ inserted, updated, total: jobs.length }, 'Upserted job batch');
  return { inserted, updated, total: jobs.length };
}

// Returns the set of externalIds already in the DB from the supplied list.
// Used by the scraper to early-exit on pages where every job is already known.
async function findExistingExternalIds(externalIds) {
  if (!externalIds || externalIds.length === 0) return new Set();
  const existing = await Job.find(
    { externalId: { $in: externalIds } },
    { externalId: 1, _id: 0 }
  ).lean();
  return new Set(existing.map((e) => e.externalId));
}

async function findJobs({ keyword, company, minMatchScore, limit = 50, skip = 0, sort = 'recent' } = {}) {
  const query = {};
  if (keyword) query.keyword = keyword;
  if (company) query.company = new RegExp(escapeRegex(company), 'i');
  if (Number.isFinite(Number(minMatchScore))) query.matchScore = { $gte: Number(minMatchScore) };

  const sortSpec =
    sort === 'match'
      ? { matchScore: -1, scrapedAt: -1 }
      : { scrapedAt: -1 };

  const [items, total] = await Promise.all([
    Job.find(query).sort(sortSpec).skip(skip).limit(Math.min(limit, 500)).lean(),
    Job.countDocuments(query),
  ]);
  return { items, total, limit, skip };
}

async function countAll() {
  return Job.countDocuments({});
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Walk every stored job and remove the ones that no longer pass the supplied
 * relevance check. Used by the `prune` CLI command when the user tightens
 * profile filters (e.g. adds a region to rejectIfContains) and wants to
 * retroactively clean up listings that slipped through earlier.
 */
async function pruneIrrelevant(isRelevantFn, { dryRun = false } = {}) {
  if (typeof isRelevantFn !== 'function') {
    throw new Error('isRelevantFn must be a function');
  }

  const jobs = await Job.find(
    {},
    { externalId: 1, title: 1, location: 1, company: 1, _id: 0 }
  ).lean();

  const samples = [];
  const toDelete = [];
  for (const job of jobs) {
    const { relevant, reason } = isRelevantFn(job);
    if (!relevant) {
      toDelete.push(job.externalId);
      if (samples.length < 10) {
        samples.push({
          externalId: job.externalId,
          title: job.title,
          location: job.location,
          company: job.company,
          reason,
        });
      }
    }
  }

  if (toDelete.length === 0) {
    return { checked: jobs.length, removed: 0, dryRun, samples: [] };
  }

  if (dryRun) {
    logger.info(
      { checked: jobs.length, wouldRemove: toDelete.length },
      'Dry run — no documents deleted'
    );
    return { checked: jobs.length, removed: 0, wouldRemove: toDelete.length, dryRun, samples };
  }

  const res = await Job.deleteMany({ externalId: { $in: toDelete } });
  const removed = res.deletedCount || 0;
  logger.info({ checked: jobs.length, removed }, 'Pruned irrelevant jobs');
  return { checked: jobs.length, removed, dryRun, samples };
}

module.exports = {
  insertNew,
  upsertMany,
  findExistingExternalIds,
  findJobs,
  countAll,
  pruneIrrelevant,
};
