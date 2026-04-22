'use strict';

const config = require('./config');
const logger = require('./config/logger');
const db = require('./config/database');
const { createApp } = require('./app');

async function main() {
  await db.connect();

  const app = createApp();
  const server = app.listen(config.server.port, () => {
    logger.info({ port: config.server.port, env: config.env }, 'API listening');
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, 'Shutting down');
    server.close(() => logger.info('HTTP server closed'));
    try {
      await db.disconnect();
    } catch (err) {
      logger.error({ err: err.message }, 'Error during shutdown');
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (err) => {
    logger.error({ err }, 'Unhandled rejection');
  });
  process.on('uncaughtException', (err) => {
    logger.error({ err }, 'Uncaught exception');
  });
}

main().catch((err) => {
  logger.error({ err: err.message, stack: err.stack }, 'Failed to start server');
  process.exit(1);
});
