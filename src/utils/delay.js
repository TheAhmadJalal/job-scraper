'use strict';

const config = require('../config');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Uniform random integer in [min, max].
function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// Random "human-like" pause using MIN_DELAY_MS / MAX_DELAY_MS from env.
function randomDelay(minMs, maxMs) {
  const min = Number.isFinite(minMs) ? minMs : config.scraper.minDelayMs;
  const max = Number.isFinite(maxMs) ? maxMs : config.scraper.maxDelayMs;
  return sleep(randomBetween(min, max));
}

module.exports = { sleep, randomBetween, randomDelay };
