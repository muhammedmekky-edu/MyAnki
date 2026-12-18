'use strict';

const DEFAULT_EASE = 2.5;
const MIN_EASE = 1.3;
const MAX_EASE = 3.0;
const DAY_MS = 24 * 60 * 60 * 1000;
const TEN_MIN_MS = 10 * 60 * 1000;
const RATINGS = ['again', 'hard', 'good', 'easy'];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function normalizeNow(now) {
  if (now instanceof Date) {
    return Number.isNaN(now.getTime()) ? new Date() : now;
  }
  const parsed = new Date(now);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function formatInterval(days) {
  const num = Number(days);
  if (!Number.isFinite(num) || num <= 0) {
    return '10m';
  }
  if (num < 1) {
    const hours = Math.max(1, Math.round(num * 24));
    return `${hours}h`;
  }
  if (num < 30) {
    return `${Math.round(num)}d`;
  }
  if (num < 365) {
    return `${(num / 30).toFixed(1).replace(/\.0$/, '')}mo`;
  }
  return `${(num / 365).toFixed(1).replace(/\.0$/, '')}y`;
}

function scheduleCard(cardState = {}, rating, now = new Date()) {
  if (!RATINGS.includes(rating)) {
    throw new Error(`Invalid SM-2 rating: ${rating}`);
  }

  const nowDate = normalizeNow(now);
  const nowMs = nowDate.getTime();
  const prevEase = clamp(
    Number.isFinite(Number(cardState.ease_factor)) && Number(cardState.ease_factor) > 0
      ? Number(cardState.ease_factor)
      : DEFAULT_EASE,
    MIN_EASE,
    MAX_EASE
  );
  const prevReps = Math.max(0, Math.floor(Number(cardState.repetitions) || 0));
  const prevInterval = Math.max(0, Number(cardState.interval_days) || 0);

  let ease_factor = prevEase;
  let repetitions = prevReps;
  let interval_days = prevInterval;
  let status = cardState.status || 'new';
  let requeueInSession = false;
  let next_due;

  if (rating === 'again') {
    repetitions = 0;
    interval_days = 0;
    ease_factor = round2(clamp(prevEase - 0.2, MIN_EASE, MAX_EASE));
    status = prevReps > 0 || status === 'review' || status === 'relearning' ? 'relearning' : 'learning';
    next_due = new Date(nowMs + TEN_MIN_MS).toISOString();
    requeueInSession = true;
  } else if (rating === 'hard') {
    ease_factor = round2(clamp(prevEase - 0.15, MIN_EASE, MAX_EASE));
    if (prevReps === 0) {
      interval_days = 0.5;
    } else if (prevReps === 1) {
      interval_days = 3;
    } else {
      interval_days = Math.max(1, Math.round(prevInterval * 1.2));
    }
    repetitions = prevReps === 0 ? 1 : prevReps + 1;
    status = interval_days >= 1 ? 'review' : 'learning';
    next_due = new Date(nowMs + interval_days * DAY_MS).toISOString();
  } else if (rating === 'good') {
    ease_factor = round2(prevEase);
    if (prevReps === 0) {
      interval_days = 1;
    } else if (prevReps === 1) {
      interval_days = 6;
    } else {
      interval_days = Math.max(prevInterval + 1, Math.round(prevInterval * prevEase));
    }
    repetitions = prevReps + 1;
    status = 'review';
    next_due = new Date(nowMs + interval_days * DAY_MS).toISOString();
  } else {
    ease_factor = round2(clamp(prevEase + 0.15, MIN_EASE, MAX_EASE));
    if (prevReps === 0) {
      interval_days = 4;
    } else if (prevReps === 1) {
      interval_days = 10;
    } else {
      interval_days = Math.max(prevInterval + 2, Math.round(prevInterval * prevEase * 1.3));
    }
    repetitions = prevReps + 1;
    status = 'review';
    next_due = new Date(nowMs + interval_days * DAY_MS).toISOString();
  }

  return {
    ease_factor,
    repetitions,
    interval_days,
    status,
    next_due,
    requeueInSession,
    label: formatInterval(interval_days),
  };
}

function previewIntervals(cardState = {}, now = new Date()) {
  const result = {};
  for (const rating of RATINGS) {
    const next = scheduleCard(cardState, rating, now);
    result[rating] = {
      interval_days: next.interval_days,
      label: next.label,
      next_due: next.next_due,
    };
  }
  return result;
}

function isCardDue(cardState, now = new Date()) {
  if (!cardState || !cardState.next_due || cardState.status === 'new') {
    return false;
  }
  const dueMs = Date.parse(cardState.next_due);
  if (Number.isNaN(dueMs)) {
    return false;
  }
  return dueMs <= normalizeNow(now).getTime();
}

module.exports = {
  DEFAULT_EASE,
  MIN_EASE,
  MAX_EASE,
  RATINGS,
  scheduleCard,
  previewIntervals,
  formatInterval,
  isCardDue,
};
