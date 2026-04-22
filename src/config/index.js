'use strict';

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

function bool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value).toLowerCase() === 'true';
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const config = {
  env: process.env.NODE_ENV || 'development',
  logLevel: process.env.LOG_LEVEL || 'info',
  server: {
    port: int(process.env.PORT, 3000),
  },
  db: {
    uri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/linkedin_jobs',
  },
  scraper: {
    headless: bool(process.env.HEADLESS, true),
    keywords: process.env.SEARCH_KEYWORDS || 'Node.js developer',
    location: process.env.SEARCH_LOCATION || '',
    maxPages: int(process.env.MAX_PAGES, 5),
    minDelayMs: int(process.env.MIN_DELAY_MS, 1500),
    maxDelayMs: int(process.env.MAX_DELAY_MS, 4000),
    maxRetries: int(process.env.MAX_RETRIES, 2),
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
  },
};

module.exports = config;
