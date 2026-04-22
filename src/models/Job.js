'use strict';

const mongoose = require('mongoose');

const jobSchema = new mongoose.Schema(
  {
    // LinkedIn's internal numeric id, extracted from the job URL. Used for deduplication.
    externalId: { type: String, required: true, unique: true, index: true },
    title: { type: String, required: true, trim: true },
    company: { type: String, trim: true, default: '' },
    location: { type: String, trim: true, default: '' },
    url: { type: String, required: true },
    postedDate: { type: String, default: '' }, // raw relative string (e.g. "2 days ago")
    postedAt: { type: Date, default: null },   // optional parsed timestamp
    keyword: { type: String, trim: true, default: '' },
    source: { type: String, default: 'linkedin' },
    scrapedAt: { type: Date, default: Date.now },
    // Personalization fields — populated when a profile is present.
    matchScore: { type: Number, default: 0, index: true },
    matchedSkills: { type: [String], default: [] },
  },
  { timestamps: true }
);

jobSchema.index({ keyword: 1, scrapedAt: -1 });
jobSchema.index({ matchScore: -1, scrapedAt: -1 });

module.exports = mongoose.model('Job', jobSchema);
