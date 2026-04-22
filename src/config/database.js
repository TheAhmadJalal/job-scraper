'use strict';

const mongoose = require('mongoose');
const config = require('./index');
const logger = require('./logger');

let connecting = null;

async function connect() {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  if (connecting) return connecting;

  mongoose.set('strictQuery', true);

  connecting = mongoose
    .connect(config.db.uri, {
      serverSelectionTimeoutMS: 10000,
      maxPoolSize: 10,
    })
    .then((conn) => {
      logger.info({ uri: redact(config.db.uri) }, 'MongoDB connected');
      return conn.connection;
    })
    .catch((err) => {
      connecting = null;
      logger.error({ err }, 'MongoDB connection failed');
      throw err;
    });

  return connecting;
}

async function disconnect() {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
  connecting = null;
  logger.info('MongoDB disconnected');
}

function redact(uri) {
  return uri.replace(/\/\/([^:]+):([^@]+)@/, '//$1:***@');
}

module.exports = { connect, disconnect };
