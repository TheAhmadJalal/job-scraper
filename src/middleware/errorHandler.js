'use strict';

const logger = require('../config/logger');
const { BlockedError } = require('../utils/errors');

function notFound(_req, res) {
  res.status(404).json({ error: 'not_found' });
}

// Express signature requires 4 args; do not remove `next` even if unused.
function errorHandler(err, _req, res, _next) {
  if (err instanceof BlockedError) {
    logger.warn({ reason: err.reason, url: err.url }, 'Scraper blocked');
    return res.status(503).json({
      error: 'blocked',
      message: 'LinkedIn blocked the scraper',
      reason: err.reason,
    });
  }

  logger.error({ err: err.message, stack: err.stack }, 'Unhandled error');
  res.status(500).json({
    error: 'internal_error',
    message: err.message || 'Something went wrong',
  });
}

module.exports = { notFound, errorHandler };
