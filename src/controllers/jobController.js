'use strict';

const jobService = require('../services/jobService');

async function listJobs(req, res, next) {
  try {
    const limit = Number.parseInt(req.query.limit, 10) || 50;
    const skip = Number.parseInt(req.query.skip, 10) || 0;
    const { keyword, company, minMatchScore, sort } = req.query;

    const result = await jobService.findJobs({
      keyword,
      company,
      minMatchScore,
      limit,
      skip,
      sort, // 'match' | 'recent' (default)
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
}

async function getStats(_req, res, next) {
  try {
    const total = await jobService.countAll();
    res.json({ total });
  } catch (err) {
    next(err);
  }
}

module.exports = { listJobs, getStats };
