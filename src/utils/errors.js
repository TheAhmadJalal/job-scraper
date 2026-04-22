'use strict';

// Thrown when LinkedIn presents a CAPTCHA, auth wall, or bot check. Stops the
// scraper cleanly — we never try to solve these.
class BlockedError extends Error {
  constructor(message, { reason, url } = {}) {
    super(message);
    this.name = 'BlockedError';
    this.reason = reason;
    this.url = url;
  }
}

module.exports = { BlockedError };
