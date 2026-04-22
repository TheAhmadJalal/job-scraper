'use strict';

const express = require('express');
const routes = require('./routes');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const logger = require('./config/logger');

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Minimal request logging. Kept tiny on purpose — swap for pino-http if needed.
  app.use((req, _res, next) => {
    logger.debug({ method: req.method, url: req.url }, 'http request');
    next();
  });

  app.use('/api', routes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
