'use strict';

// puppeteer-extra + stealth reduce the most obvious automation fingerprints
// (webdriver flag, missing plugins, etc). This does NOT bypass CAPTCHAs — if
// LinkedIn shows one, the scraper stops.
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const config = require('../config');
const logger = require('../config/logger');
const { randomUserAgent } = require('./userAgents');

puppeteer.use(StealthPlugin());

async function launchBrowser() {
  const userAgent = randomUserAgent();
  logger.info({ headless: config.scraper.headless, userAgent }, 'Launching browser');

  const browser = await puppeteer.launch({
    headless: config.scraper.headless ? 'new' : false,
    executablePath: config.scraper.executablePath,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-dev-shm-usage',
      '--window-size=1366,900',
      `--user-agent=${userAgent}`,
    ],
    defaultViewport: { width: 1366, height: 900 },
  });

  return { browser, userAgent };
}

async function newStealthPage(browser, userAgent) {
  const page = await browser.newPage();
  await page.setUserAgent(userAgent);
  await page.setExtraHTTPHeaders({
    'Accept-Language': 'en-US,en;q=0.9',
  });
  // Block heavyweight resources we don't need (fonts, media, stylesheets can stay —
  // removing them too aggressively is itself a bot signal).
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const type = req.resourceType();
    if (type === 'media' || type === 'font') {
      req.abort().catch(() => {});
    } else {
      req.continue().catch(() => {});
    }
  });
  return page;
}

module.exports = { launchBrowser, newStealthPage };
