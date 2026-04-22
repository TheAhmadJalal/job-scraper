'use strict';

const { sleep } = require('./delay');
const logger = require('../config/logger');

// Retry a function with exponential backoff. Callers can pass a `shouldRetry`
// predicate to skip retry for unrecoverable errors (e.g. CAPTCHA detected).
async function withRetry(fn, { retries = 2, baseDelayMs = 1000, shouldRetry = () => true, label = 'op' } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt === retries || !shouldRetry(err)) {
        throw err;
      }
      const wait = baseDelayMs * Math.pow(2, attempt);
      logger.warn({ err: err.message, attempt: attempt + 1, wait, label }, 'Retrying after failure');
      await sleep(wait);
    }
  }
  throw lastErr;
}

module.exports = { withRetry };
