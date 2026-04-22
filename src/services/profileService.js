'use strict';

const fs = require('fs');
const path = require('path');
const logger = require('../config/logger');

const PROFILE_PATH = path.resolve(process.cwd(), 'data', 'profile.json');

let cached = null;

function loadProfile() {
  if (cached) return cached;
  if (!fs.existsSync(PROFILE_PATH)) {
    throw new Error(`Profile not found at ${PROFILE_PATH}`);
  }
  const raw = fs.readFileSync(PROFILE_PATH, 'utf8');
  cached = JSON.parse(raw);
  logger.debug({ name: cached.name }, 'Profile loaded');
  return cached;
}

// Reset cache — handy for tests / hot reload.
function reset() {
  cached = null;
}

// Flatten the skills object into a single lowercased list for matching.
function allSkills(profile) {
  const groups = profile.skills || {};
  const flat = [];
  for (const key of Object.keys(groups)) {
    if (Array.isArray(groups[key])) flat.push(...groups[key]);
  }
  return Array.from(new Set(flat.map((s) => s.toLowerCase())));
}

/**
 * Translate a preferredLocations entry into scraper params.
 *
 *   "Remote"  -> { location: <user's country>, workplaceType: 'remote' }
 *                Empirically, LinkedIn's guest endpoint returns very thin or
 *                empty results when f_WT=2 is sent without a geo context. We
 *                attach the user's country so the search has somewhere to
 *                anchor — worldwide-open remote jobs still surface (they match
 *                every geography), and our isLocationAcceptable filter rejects
 *                anything actually region-locked to elsewhere.
 *   Any other string -> { location: <as-is>, workplaceType: undefined }
 */
function resolveLocationToken(token, fallbackGeo = '') {
  const t = String(token || '').trim();
  if (!t) return { location: fallbackGeo, workplaceType: undefined };
  if (/^remote$/i.test(t)) return { location: fallbackGeo, workplaceType: 'remote' };
  return { location: t, workplaceType: undefined };
}

/**
 * Build a prioritized list of search queries from the profile.
 *
 * Loop order is (role outer × location inner): for the top-ranked roles, try
 * every preferred location. This guarantees each top role gets a worldwide-
 * remote AND a local-geo variant inside the `topN` cap, instead of burning all
 * slots on one location.
 */
function buildSearchPlan(profile = loadProfile(), { topN, maxPages } = {}) {
  const preferredLocations = (profile.location && profile.location.preferredLocations) || ['Remote'];
  const targetRoles = profile.targetRoles || [];
  const cap = topN ?? profile.searchPreferences?.topNQueries ?? 6;
  const pages = maxPages ?? profile.searchPreferences?.maxPagesPerQuery ?? 3;

  // Prefer an explicit country from the profile; fall back to the first
  // residentIn entry if country isn't set.
  const fallbackGeo =
    (profile.location && profile.location.country) ||
    (profile.locationFilter && profile.locationFilter.residentIn && profile.locationFilter.residentIn[0]) ||
    '';

  const plan = [];
  const seen = new Set();

  for (let roleIdx = 0; roleIdx < targetRoles.length && plan.length < cap; roleIdx++) {
    const keywords = targetRoles[roleIdx];

    for (let locIdx = 0; locIdx < preferredLocations.length && plan.length < cap; locIdx++) {
      const resolved = resolveLocationToken(preferredLocations[locIdx], fallbackGeo);
      const key = `${keywords.toLowerCase()}|${resolved.location.toLowerCase()}|${resolved.workplaceType || ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      plan.push({
        keywords,
        location: resolved.location,
        workplaceType: resolved.workplaceType,
        maxPages: pages,
      });
    }
  }

  return plan;
}

/**
 * Score a scraped job against the profile. Score is a simple integer based on
 * how many profile skills appear in the job title. Returns { score, matchedSkills, excluded }.
 * `excluded: true` means the title matches an excludedRoles term and should be filtered out.
 *
 * We only have the title from the LinkedIn guest endpoint (no description), so
 * matching is coarse — but skill-name hits in titles are strongly signal-rich
 * (a "React Node.js Developer" title almost always means those skills are required).
 */
function scoreJob(job, profile = loadProfile()) {
  const title = (job.title || '').toLowerCase();
  const skills = allSkills(profile);
  const excluded = (profile.excludedRoles || []).map((s) => s.toLowerCase());

  if (excluded.some((term) => title.includes(term))) {
    return { score: 0, matchedSkills: [], excluded: true };
  }

  const matched = [];
  for (const skill of skills) {
    if (!skill) continue;
    // Use word-ish boundary so "java" doesn't match "javascript".
    const pattern = new RegExp(`(^|[^a-z0-9+#.])${escapeRegex(skill)}([^a-z0-9+#.]|$)`, 'i');
    if (pattern.test(title)) matched.push(skill);
  }

  // Tiny seniority bonus/penalty.
  let score = matched.length;
  if (/\b(junior|jr\.?)\b/i.test(title)) score += 0; // neutral — mid can take junior roles
  if (/\b(intern|internship)\b/i.test(title)) score -= 2;
  if (/\b(senior|sr\.?|lead)\b/i.test(title)) score -= 1;

  return { score, matchedSkills: matched, excluded: false };
}

// Region / country / timezone markers LinkedIn puts in location strings.
// We use this list only to *detect* whether a role is geographically restricted.
// We never decide per-country policy here — that's driven by the user's profile
// (residentIn / canRelocateTo). A region appearing here is not "bad"; it's only
// bad if it's the only region mentioned and the user doesn't live there.
const REGION_MARKERS = [
  'united states', 'united states of america', 'usa', 'u.s.', 'u.s.a.', 'america',
  'united kingdom', 'uk', 'great britain', 'england', 'scotland', 'wales',
  'canada', 'australia', 'new zealand', 'ireland',
  'india', 'pakistan', 'bangladesh', 'sri lanka', 'nepal',
  'germany', 'france', 'spain', 'italy', 'netherlands', 'belgium', 'switzerland',
  'poland', 'portugal', 'austria', 'sweden', 'norway', 'denmark', 'finland',
  'czech republic', 'czechia', 'hungary', 'romania', 'bulgaria', 'greece',
  'singapore', 'japan', 'china', 'hong kong', 'taiwan', 'south korea',
  'philippines', 'indonesia', 'malaysia', 'thailand', 'vietnam',
  'uae', 'united arab emirates', 'saudi arabia', 'qatar', 'kuwait', 'bahrain', 'oman',
  'egypt', 'south africa', 'kenya', 'nigeria', 'morocco',
  'brazil', 'mexico', 'argentina', 'colombia', 'chile', 'peru',
  // Regional blocs
  'emea', 'apac', 'americas', 'latam', 'mena', 'eu', 'european union',
  // Time-zone markers — LinkedIn uses these almost exclusively to signal
  // "we only hire in this geography"
  'est time zone', 'pst time zone', 'cst time zone', 'mst time zone',
  'et time zone', 'pt time zone', 'ct time zone',
  'est', 'pst', 'pdt', 'edt', 'cst', 'cet', 'gmt',
];

function wordBoundaryMatch(haystack, needle) {
  // word-ish boundary: allow punctuation around the token, don't match inside
  // another word. Works for multi-word needles like "united states".
  const esc = escapeRegex(needle);
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, 'i').test(haystack);
}

function detectWorkMode(locationStr) {
  const s = locationStr.toLowerCase();
  if (/\bhybrid\b/.test(s)) return 'hybrid';
  if (/\b(on[\s-]?site|onsite)\b/.test(s)) return 'onsite';
  if (/\b(remote|worldwide|anywhere)\b/.test(s)) return 'remote';
  return null; // ambiguous — treat as "location-bound"
}

function detectRegionsMentioned(locationStr) {
  const hits = [];
  for (const marker of REGION_MARKERS) {
    if (wordBoundaryMatch(locationStr, marker)) hits.push(marker);
  }
  return hits;
}

function isWithinReach(locationStr, filter) {
  const reach = [
    ...(filter.residentIn || []),
    ...(filter.canRelocateTo || []),
  ];
  for (const place of reach) {
    if (place && wordBoundaryMatch(locationStr, place)) return place;
  }
  return null;
}

/**
 * Decide if a job's location string is feasible for this candidate.
 *
 * The rule is strictly about feasibility — can the candidate realistically
 * work this job from where they live, or relocate if they've signaled they
 * will? We do NOT maintain a country blacklist; a country is only "bad" when
 * the job requires being there and the candidate isn't (and can't be).
 *
 *   Remote, no region mentioned           -> accept (worldwide-ish)
 *   Remote, region mentioned, includes me -> accept
 *   Remote, region mentioned, excludes me -> reject (restricted remote)
 *   On-site / Hybrid, within my reach     -> accept
 *   On-site / Hybrid, outside my reach    -> reject
 *   Mode unknown, within reach            -> accept
 *   Mode unknown, outside reach           -> reject
 *
 * Empty location => accepted (unknown, let the user decide).
 */
function isLocationAcceptable(locationStr, profile = loadProfile()) {
  const filter = profile.locationFilter;
  if (!filter) return { ok: true, reason: 'no-filter' };
  if (!locationStr || !locationStr.trim()) return { ok: true, reason: 'no-location' };

  const mode = detectWorkMode(locationStr);
  const reachHit = isWithinReach(locationStr, filter);
  const regions = detectRegionsMentioned(locationStr);

  if (mode === 'remote') {
    if (filter.allowRemote === false) {
      return { ok: false, reason: 'remote-disallowed-by-profile' };
    }
    if (regions.length === 0) {
      return { ok: true, reason: 'remote-worldwide' };
    }
    if (reachHit) {
      return { ok: true, reason: `remote-includes:${reachHit}` };
    }
    return { ok: false, reason: `remote-restricted-to:${regions.join('/')}` };
  }

  // hybrid, onsite, or mode-unknown — all require physical presence.
  if (reachHit) {
    return { ok: true, reason: `${mode || 'location'}-within-reach:${reachHit}` };
  }
  return { ok: false, reason: `${mode || 'location'}-outside-reach` };
}

/**
 * Combined relevance gate: excluded role OR bad location => irrelevant.
 * Used by the scraper (pre-insert) and by the prune command (post-hoc).
 */
function isJobRelevant(job, profile = loadProfile()) {
  const { excluded } = scoreJob(job, profile);
  if (excluded) return { relevant: false, reason: 'excluded-role' };

  const locCheck = isLocationAcceptable(job.location, profile);
  if (!locCheck.ok) return { relevant: false, reason: locCheck.reason };

  return { relevant: true, reason: locCheck.reason };
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = {
  loadProfile,
  reset,
  buildSearchPlan,
  scoreJob,
  allSkills,
  isLocationAcceptable,
  isJobRelevant,
};
