'use strict';

const express = require('express');
const jobController = require('../controllers/jobController');
const scraperController = require('../controllers/scraperController');

const router = express.Router();

router.get('/health', (_req, res) => res.json({ status: 'ok' }));

router.get('/jobs', jobController.listJobs);
router.get('/jobs/stats', jobController.getStats);

router.post('/scrape', scraperController.triggerScrape);
router.get('/scrape/plan', scraperController.getPlan);
router.get('/profile', scraperController.getProfile);

module.exports = router;
