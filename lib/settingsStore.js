'use strict';

const fs = require('fs');
const path = require('path');

const VALID_THEMES = ['anki-light', 'anki-dark', 'sepia', 'midnight', 'forest'];
const VALID_FONTS = ['sans', 'serif', 'mono', 'rounded', 'arabic'];
const VALID_WIDTHS = ['compact', 'normal', 'wide'];
const VALID_ORDERS = ['standard', 'shuffle', 'weakest-first'];

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'anki-light',
  fontFamily: 'sans',
  fontSize: 22,
  cardWidth: 'normal',
  shuffle: false,
  orderMode: 'standard',
  dailyNewLimit: 25,
  dailyGoal: 30,
  motion: 'subtle',
  flipShortCards: false,
  showTimer: false,
  decksDir: '',
});

function sanitizeSettings(raw = {}) {
  const next = { ...DEFAULT_SETTINGS };

  if (VALID_THEMES.includes(raw.theme)) {
    next.theme = raw.theme;
  }
  if (VALID_FONTS.includes(raw.fontFamily)) {
    next.fontFamily = raw.fontFamily;
  }
  if (VALID_WIDTHS.includes(raw.cardWidth)) {
    next.cardWidth = raw.cardWidth;
  }

  const parsedSize = Number(raw.fontSize);
  if (Number.isFinite(parsedSize)) {
    next.fontSize = Math.min(36, Math.max(16, Math.round(parsedSize)));
  }

  if (typeof raw.shuffle === 'boolean') {
    next.shuffle = raw.shuffle;
  }

  if (VALID_ORDERS.includes(raw.orderMode)) {
    next.orderMode = raw.orderMode;
    next.shuffle = raw.orderMode === 'shuffle';
  } else if (typeof raw.shuffle === 'boolean') {
    next.orderMode = raw.shuffle ? 'shuffle' : 'standard';
  }

  const parsedLimit = Number(raw.dailyNewLimit);
  if (Number.isFinite(parsedLimit)) {
    next.dailyNewLimit = Math.min(500, Math.max(5, Math.round(parsedLimit)));
  }

  const goal = Number(raw.dailyGoal);
  if (Number.isFinite(goal)) next.dailyGoal = Math.min(1000, Math.max(1, Math.round(goal)));
  if (['off', 'subtle', 'full'].includes(raw.motion)) next.motion = raw.motion;
  if (typeof raw.flipShortCards === 'boolean') next.flipShortCards = raw.flipShortCards;
  if (typeof raw.showTimer === 'boolean') next.showTimer = raw.showTimer;

  if (typeof raw.decksDir === 'string') {
    next.decksDir = raw.decksDir.trim();
  }

  return next;
}

function loadSettings(settingsPath) {
  try {
    if (!fs.existsSync(settingsPath)) {
      return { ...DEFAULT_SETTINGS };
    }
    const content = fs.readFileSync(settingsPath, 'utf8');
    const parsed = JSON.parse(content);
    return sanitizeSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settingsPath, patch = {}) {
  const current = loadSettings(settingsPath);
  const nextPatch = { ...patch };
  if (typeof nextPatch.shuffle === 'boolean' && !VALID_ORDERS.includes(nextPatch.orderMode)) {
    nextPatch.orderMode = nextPatch.shuffle ? 'shuffle' : 'standard';
  } else if (VALID_ORDERS.includes(nextPatch.orderMode) && typeof nextPatch.shuffle !== 'boolean') {
    nextPatch.shuffle = nextPatch.orderMode === 'shuffle';
  }
  const merged = sanitizeSettings({ ...current, ...nextPatch });
  const dir = path.dirname(settingsPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${settingsPath}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, settingsPath);
  return merged;
}

module.exports = {
  DEFAULT_SETTINGS,
  VALID_THEMES,
  VALID_FONTS,
  VALID_WIDTHS,
  VALID_ORDERS,
  sanitizeSettings,
  loadSettings,
  saveSettings,
};
