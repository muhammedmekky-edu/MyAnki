'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { exec } = require('child_process');

const { createReviewStore } = require('./lib/reviewStore');
const { scheduleCard, previewIntervals, isCardDue, RATINGS } = require('./lib/sm2');
const { loadSettings, saveSettings } = require('./lib/settingsStore');
const { computeCardWeakness, eligibleForFocus, reviewActivity, computeStudyStreakDays, computeAnalytics, buildSessionAnalysis } = require('./lib/analytics');
const {
  loadDecksFromFolder,
  listRemovedDecks,
  dropDeck,
  restoreDeck,
  loadMemory,
  readableMemoryPath,
  saveMemory,
  importDeckFile,
} = require('./lib/excelStore');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function openBrowserUrl(url) {
  if (process.platform === 'win32') {
    exec(`start "" "${url}"`, () => {});
  } else if (process.platform === 'darwin') {
    exec(`open "${url}"`, () => {});
  } else {
    exec(`xdg-open "${url}"`, () => {});
  }
}

function createAppServer({ baseDir = __dirname, port = 3847, host = '127.0.0.1' } = {}) {
  const resolvedBase = path.resolve(baseDir);
  const publicDir = path.join(resolvedBase, 'public');
  const defaultDecksDir = path.join(resolvedBase, 'decks');
  const dataDir = path.join(resolvedBase, 'data');
  const backupsDir = path.join(dataDir, 'backups');
  const settingsPath = path.join(dataDir, 'settings.json');
  const memoryPath = path.join(dataDir, 'study_memory.xlsx');

  fs.mkdirSync(defaultDecksDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });

  function getActiveDecksDir(settings) {
    const raw = (settings && settings.decksDir) ? settings.decksDir.trim() : '';
    if (!raw) return defaultDecksDir;
    return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(resolvedBase, raw);
  }

  const reviews = createReviewStore(memoryPath, backupsDir,
    () => loadDecksFromFolder(getActiveDecksDir(loadSettings(settingsPath))).decks);
  let recoveryTimer;

  function syncWorkbook() {
    try {
      reviews.sync();
    } catch (error) {
      console.error('Workbook sync will retry:', error.message);
    }
  }

  function loadDeckMemory(decks) {
    const memory = reviews.load();
    for (const { cards } of decks) {
      for (const card of cards) {
        if (!card.legacyId || !memory.cardMemoryMap.has(card.legacyId)) continue;
        const previous = memory.cardMemoryMap.get(card.legacyId);
        if (!memory.cardMemoryMap.has(card.card_id)) {
          memory.cardMemoryMap.set(card.card_id, { ...previous, card_id: card.card_id });
        }
        memory.cardMemoryMap.delete(card.legacyId);
        for (const review of memory.reviewLog) {
          if (review.card_id === card.legacyId) review.card_id = card.card_id;
        }
      }
    }
    return memory;
  }

  function getReviewsMap(reviewLog = []) {
    const map = new Map();
    for (const r of reviewLog) {
      if (!r || !r.card_id) continue;
      if (!map.has(r.card_id)) map.set(r.card_id, []);
      map.get(r.card_id).push(r);
    }
    return map;
  }

  function buildDeckSummaries(decks, memory, now, newLimit) {
    const reviewsMap = getReviewsMap(memory.reviewLog);
    const cardMemoryMap = memory.cardMemoryMap;

    return decks.map((deck) => {
      let newCount = 0;
      let learningCount = 0;
      let dueCount = 0;
      let weakCount = 0;
      let masteredCount = 0;
      let deckAttempts = 0;
      let deckWeightedCorrect = 0;

      const partStatsMap = new Map();

      for (const card of deck.cards) {
        const mem = cardMemoryMap.get(card.card_id) || {};
        const cardReviews = reviewsMap.get(card.card_id) || [];
        const weakness = computeCardWeakness(mem, cardReviews, now);

        const attempts = Number(mem.total_attempts) || 0;
        const status = mem.status || 'new';
        const isDue = attempts > 0 && isCardDue(mem, now);
        const isLearning = attempts > 0 && (status === 'learning' || status === 'relearning');
        const isDueReview = attempts > 0 && !isLearning && isDue;
        const isMastered =
          attempts > 0 &&
          status === 'review' &&
          ((Number(mem.interval_days) || 0) >= 6 || (Number(mem.current_streak) || 0) >= 3) &&
          !weakness.needsFocus;

        if (attempts === 0) newCount += 1;
        else if (isLearning) learningCount += 1;
        else if (isDueReview) dueCount += 1;

        if (eligibleForFocus(weakness, mem)) weakCount += 1;
        if (isMastered) masteredCount += 1;

        if (attempts > 0) {
          deckAttempts += attempts;
          deckWeightedCorrect += (Number(mem.correct_count) || 0) + 0.5 * (Number(mem.hard_count) || 0);
        }

        if (!partStatsMap.has(card.part)) {
          partStatsMap.set(card.part, {
            part: card.part,
            totalCards: 0,
            newCount: 0,
            learningCount: 0,
            dueCount: 0,
            weakCount: 0,
            masteredCount: 0,
            attempts: 0,
            weightedCorrect: 0,
          });
        }
        const ps = partStatsMap.get(card.part);
        ps.totalCards += 1;
        if (attempts === 0) ps.newCount += 1;
        else if (isLearning) ps.learningCount += 1;
        else if (isDueReview) ps.dueCount += 1;
        if (eligibleForFocus(weakness, mem)) ps.weakCount += 1;
        if (isMastered) ps.masteredCount += 1;
        if (attempts > 0) {
          ps.attempts += attempts;
          ps.weightedCorrect += (Number(mem.correct_count) || 0) + 0.5 * (Number(mem.hard_count) || 0);
        }
      }

      const parts = [...partStatsMap.values()].map((ps) => ({
        part: ps.part,
        totalCards: ps.totalCards,
        newCount: ps.newCount,
        learningCount: ps.learningCount,
        dueCount: ps.dueCount,
        weakCount: ps.weakCount,
        masteredCount: ps.masteredCount,
        accuracyPct: ps.attempts > 0 ? Math.round((ps.weightedCorrect / ps.attempts) * 100) : 0,
      }));

      const masteryPct = deck.totalCards > 0 ? Math.round((masteredCount / deck.totalCards) * 100) : 0;
      const accuracyPct = deckAttempts > 0 ? Math.round((deckWeightedCorrect / deckAttempts) * 100) : 0;

      return {
        id: deck.id,
        name: deck.name,
        fileName: deck.fileName,
        format: deck.format,
        totalCards: deck.totalCards,
        newCount,
        learningCount,
        dueCount,
        studyCount: dueCount + learningCount + Math.min(newCount, newLimit),
        weakCount,
        masteredCount,
        masteryPct,
        accuracyPct,
        parts,
      };
    });
  }

  function serveStatic(reqPath, res) {
    let relPath = decodeURIComponent(reqPath.split('?')[0]);
    if (relPath === '/' || relPath === '') {
      relPath = '/index.html';
    }
    const cleanRel = relPath.replace(/^\/+/, '');
    const targetPath = path.resolve(publicDir, cleanRel);

    if (targetPath !== publicDir && !targetPath.startsWith(publicDir + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const ext = path.extname(targetPath).toLowerCase();
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'",

    });
    fs.createReadStream(targetPath).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = reqUrl.pathname;
      const method = req.method || 'GET';

      if (method === 'GET' && pathname === '/api/health') {
        const settings = loadSettings(settingsPath);
        const decksDir = getActiveDecksDir(settings);
        const { decks } = loadDecksFromFolder(decksDir);
        const totalCards = decks.reduce((sum, d) => sum + d.totalCards, 0);
        return sendJson(res, 200, {
          ok: true,
          version: '1.0.0',
          decksDir,
          memoryPath,
          totalDecks: decks.length,
          totalCards,
        });
      }

      if (method === 'GET' && pathname === '/api/decks') {
        const settings = loadSettings(settingsPath);
        const decksDir = getActiveDecksDir(settings);
        const { decks, warnings } = loadDecksFromFolder(decksDir);
        const memory = loadDeckMemory(decks);
        const now = new Date();
        const summaries = buildDeckSummaries(decks, memory, now, settings.dailyNewLimit);
        const activity = reviewActivity(memory.reviewLog, now);
        return sendJson(res, 200, {
          decks: summaries,
          removedDecks: listRemovedDecks(decksDir),
          reviewsToday: activity.at(-1).count,
          streak: computeStudyStreakDays(memory.reviewLog, memory.sessions, now),
          warnings,
          decksDir,
          memoryPath,
        });
      }

      if (method === 'GET' && pathname === '/api/study-queue') {
        const settings = loadSettings(settingsPath);
        const decksDir = getActiveDecksDir(settings);
        const { decks } = loadDecksFromFolder(decksDir);
        const memory = loadDeckMemory(decks);
        const reviewsMap = getReviewsMap(memory.reviewLog);
        const now = new Date();

        const deckParam = (reqUrl.searchParams.get('deck') || 'ALL').trim();
        const mode = (reqUrl.searchParams.get('mode') || 'spaced').trim().toLowerCase();
        const partParam = (reqUrl.searchParams.get('part') || '').trim();
        const orderParam = (reqUrl.searchParams.get('order') || settings.orderMode || 'standard').trim().toLowerCase();

        const selectedDecks = deckParam.toUpperCase() === 'ALL'
          ? decks
          : decks.filter(
              (d) =>
                d.id === deckParam ||
                d.name.toLowerCase() === deckParam.toLowerCase() ||
                d.fileName.toLowerCase() === deckParam.toLowerCase()
            );

        let candidateCards = [];
        for (const deck of selectedDecks) {
          for (const card of deck.cards) {
            if (partParam && card.part !== partParam) continue;
            const mem = memory.cardMemoryMap.get(card.card_id) || {
              card_id: card.card_id,
              status: 'new',
              total_attempts: 0,
              correct_count: 0,
              hard_count: 0,
              wrong_count: 0,
              accuracy_pct: 0,
              current_streak: 0,
              lapses: 0,
              repetitions: 0,
              ease_factor: 2.5,
              interval_days: 0,
              last_rating: '',
              last_reviewed: '',
              next_due: '',
            };
            const cardReviews = reviewsMap.get(card.card_id) || [];
            const weakness = computeCardWeakness(mem, cardReviews, now);
            const isDue = (Number(mem.total_attempts) || 0) > 0 && isCardDue(mem, now);

            candidateCards.push({
              ...card,
              mem,
              weakness,
              isDue,
              previewIntervals: previewIntervals(mem, now),
            });
          }
        }

        let queue = [];
        if (mode === 'spaced') {
          const learningDue = candidateCards.filter(
            (c) => (Number(c.mem.total_attempts) || 0) > 0 &&
              (c.mem.status === 'learning' || c.mem.status === 'relearning') &&
              c.isDue
          );
          const reviewDue = candidateCards.filter(
            (c) => (Number(c.mem.total_attempts) || 0) > 0 &&
              c.mem.status !== 'learning' &&
              c.mem.status !== 'relearning' &&
              c.isDue
          );
          const learningPending = candidateCards.filter(
            (c) => (Number(c.mem.total_attempts) || 0) > 0 &&
              (c.mem.status === 'learning' || c.mem.status === 'relearning') &&
              !c.isDue
          );
          const newCards = candidateCards
            .filter((c) => (Number(c.mem.total_attempts) || 0) === 0)
            .slice(0, settings.dailyNewLimit || 25);

          queue = [...learningDue, ...reviewDue, ...learningPending, ...newCards];
        } else if (mode === 'weak') {
          queue = candidateCards.filter((c) => eligibleForFocus(c.weakness, c.mem));
          if (orderParam === 'standard') {
            queue.sort((a, b) => b.weakness.weaknessScore - a.weakness.weaknessScore);
          }
        } else {
          // 'exam' mode includes all matching cards
          queue = candidateCards;
        }

        if (orderParam === 'shuffle') {
          queue = shuffleArray(queue);
        } else if (orderParam === 'weakest-first') {
          queue.sort((a, b) => {
            if (b.weakness.weaknessScore !== a.weakness.weaknessScore) {
              return b.weakness.weaknessScore - a.weakness.weaknessScore;
            }
            if (Number(b.isDue) !== Number(a.isDue)) {
              return Number(b.isDue) - Number(a.isDue);
            }
            return (Number(b.mem.wrong_count) || 0) - (Number(a.mem.wrong_count) || 0);
          });
        }

        return sendJson(res, 200, {
          deck: deckParam,
          mode,
          part: partParam,
          order: orderParam,
          totalAvailable: candidateCards.length,
          cards: queue,
        });
      }

      if (method === 'POST' && pathname === '/api/review') {
        const body = await readJsonBody(req);
        const {
          card_id,
          deck = '',
          part = 'General',
          question = '',
          answer = '',
          rating,
          mode = 'spaced',
          session_id = '',
          response_time_sec = 0,
          attempt_id = '',
          updateSchedule = true,
        } = body || {};

        if (!card_id || typeof card_id !== 'string') {
          return sendJson(res, 400, { error: 'card_id is required' });
        }
        if (typeof attempt_id !== 'string' || attempt_id.length > 96) {
          return sendJson(res, 400, { error: 'Invalid review ID.' });
        }
        if (!RATINGS.includes(rating)) {
          return sendJson(res, 400, { error: 'rating must be again, hard, good, or easy' });
        }

        const settings = loadSettings(settingsPath);
        const decksDir = getActiveDecksDir(settings);
        const { decks } = loadDecksFromFolder(decksDir);
        const memory = loadDeckMemory(decks);
        const now = new Date();
        const nowIso = now.toISOString();

        const knownReview = attempt_id && memory.reviewLog.find((review) => review.attempt_id === attempt_id);
        if (knownReview) {
          if (knownReview.card_id !== card_id || knownReview.session_id !== session_id || knownReview.rating !== rating) {
            return sendJson(res, 409, { error: 'This review ID is already in use.' });
          }
          const card = memory.cardMemoryMap.get(card_id);
          const weakness = computeCardWeakness(card, getReviewsMap(memory.reviewLog).get(card_id), now);
          return sendJson(res, 200, {
            ok: true, card, weakness, previewIntervals: previewIntervals(card, now),
            requeueInSession: knownReview.rating === 'again',
            saveResult: { ok: true, queued: true },
          });
        }
        if (memory.sessions.some((session) => session.session_id === session_id)) {
          return sendJson(res, 409, { error: 'This session is already finished.' });
        }
        const previousCard = memory.cardMemoryMap.get(card_id);
        const prev = previousCard || {
          card_id,
          deck,
          part,
          question,
          answer,
          status: 'new',
          total_attempts: 0,
          correct_count: 0,
          hard_count: 0,
          wrong_count: 0,
          accuracy_pct: 0,
          current_streak: 0,
          lapses: 0,
          repetitions: 0,
          ease_factor: 2.5,
          interval_days: 0,
          last_rating: '',
          last_reviewed: '',
          next_due: '',
          weakness_score: 0,
          needs_focus: false,
        };

        const prevInterval = Number(prev.interval_days) || 0;
        const sm2 = updateSchedule !== false
          ? scheduleCard(prev, rating, now)
          : {
              ease_factor: Number(prev.ease_factor) || 2.5,
              repetitions: Number(prev.repetitions) || 0,
              interval_days: prevInterval,
              status: prev.status === 'new' ? 'learning' : prev.status,
              next_due: prev.next_due || nowIso,
              requeueInSession: rating === 'again',
            };

        const total_attempts = (Number(prev.total_attempts) || 0) + 1;
        let correct_count = Number(prev.correct_count) || 0;
        let hard_count = Number(prev.hard_count) || 0;
        let wrong_count = Number(prev.wrong_count) || 0;
        let current_streak = Number(prev.current_streak) || 0;
        let lapses = Number(prev.lapses) || 0;

        if (rating === 'again') {
          wrong_count += 1;
          current_streak = 0;
          lapses += 1;
        } else if (rating === 'hard') {
          hard_count += 1;
          current_streak += 1;
        } else {
          correct_count += 1;
          current_streak += 1;
        }

        // Keep only scheduling fields in the undo snapshot so long answers fit the workbook.
        const previousState = previousCard && { ...previousCard };
        if (previousState) {
          delete previousState.question;
          delete previousState.answer;
        }
        const reviewEntry = {
          attempt_id: String(attempt_id || ''),
          previous_state: attempt_id ? JSON.stringify(previousState || null) : '',
          timestamp: nowIso,
          session_id: String(session_id || ''),
          mode: String(mode || 'spaced'),
          deck: deck || prev.deck,
          part: part || prev.part,
          card_id,
          question: question || prev.question,
          rating,
          is_wrong: rating === 'again',
          response_time_sec: Math.max(0, Math.round(Number(response_time_sec) || 0)),
          prev_interval: prevInterval,
          new_interval: sm2.interval_days,
        };
        memory.reviewLog.push(reviewEntry);

        const updatedCard = {
          card_id,
          deck: deck || prev.deck,
          part: part || prev.part,
          question: question || prev.question,
          answer: answer || prev.answer,
          status: sm2.status,
          total_attempts,
          correct_count,
          hard_count,
          wrong_count,
          accuracy_pct: Math.round(((correct_count + 0.5 * hard_count) / total_attempts) * 100),
          current_streak,
          lapses,
          repetitions: sm2.repetitions,
          ease_factor: sm2.ease_factor,
          interval_days: sm2.interval_days,
          last_rating: rating,
          last_reviewed: nowIso,
          next_due: sm2.next_due,
          weakness_score: 0,
          needs_focus: false,
        };

        const cardReviews = memory.reviewLog.filter((r) => r.card_id === card_id);
        const weakness = computeCardWeakness(updatedCard, cardReviews, now);
        updatedCard.weakness_score = weakness.weaknessScore;
        updatedCard.needs_focus = weakness.needsFocus;

        memory.cardMemoryMap.set(card_id, updatedCard);

        const saveResult = reviews.commit(memory);

        return sendJson(res, 200, {
          ok: true,
          card: updatedCard,
          weakness,
          previewIntervals: previewIntervals(updatedCard, now),
          requeueInSession: Boolean(sm2.requeueInSession),
          saveResult,
        });
      }

      if (method === 'POST' && pathname === '/api/review/undo') {
        const { attempt_id, session_id } = await readJsonBody(req);
        if (!attempt_id || !session_id) return sendJson(res, 400, { error: 'Review and session IDs are required.' });
        const { decks } = loadDecksFromFolder(getActiveDecksDir(loadSettings(settingsPath)));
        const memory = loadDeckMemory(decks);
        if (memory.sessions.some((session) => session.session_id === session_id)) {
          return sendJson(res, 409, { error: 'This session is already finished.' });
        }
        const index = memory.reviewLog.findIndex((review) => review.attempt_id === attempt_id);
        if (index === -1) return sendJson(res, 200, { ok: true });
        const review = memory.reviewLog[index];
        if (review.session_id !== session_id || memory.reviewLog.slice(index + 1)
          .some((item) => item.session_id === session_id || item.card_id === review.card_id)) {
          return sendJson(res, 409, { error: 'Only the latest rating can be undone.' });
        }
        const previous = JSON.parse(review.previous_state);
        if (previous) {
          const current = memory.cardMemoryMap.get(review.card_id);
          memory.cardMemoryMap.set(review.card_id, { ...current, ...previous, card_id: review.card_id });
        } else {
          memory.cardMemoryMap.delete(review.card_id);
        }
        memory.reviewLog.splice(index, 1);
        const saveResult = reviews.commit(memory);
        return sendJson(res, 200, { ok: true, saveResult });
      }

      if (method === 'POST' && pathname === '/api/sessions') {
        const body = await readJsonBody(req);
        const {
          session_id = `sess_${Date.now()}`,
          deck = 'ALL',
          mode = 'spaced',
          total_cards = 0,
          again_count = 0,
          hard_count = 0,
          good_count = 0,
          easy_count = 0,
          duration_sec = 0,
          results = [],
        } = body || {};

        const settings = loadSettings(settingsPath);
        const decksDir = getActiveDecksDir(settings);
        const { decks } = loadDecksFromFolder(decksDir);
        const memory = loadDeckMemory(decks);
        const now = new Date();

        const total = Number(total_cards) || results.length || 0;
        const again = Number(again_count) || 0;
        const hard = Number(hard_count) || 0;
        const good = Number(good_count) || 0;
        const easy = Number(easy_count) || 0;
        const score_pct = total > 0 ? Math.round(((good + easy + 0.5 * hard) / total) * 100) : 0;

        // Determine weakest part from session results
        const partScores = new Map();
        for (const r of results) {
          const p = r.part || 'General';
          if (!partScores.has(p)) partScores.set(p, { total: 0, wrong: 0, hard: 0 });
          const ps = partScores.get(p);
          ps.total += 1;
          if (r.rating === 'again') ps.wrong += 1;
          if (r.rating === 'hard') ps.hard += 1;
        }
        let weakest_part = '';
        let lowestAcc = 101;
        for (const [partName, ps] of partScores.entries()) {
          const acc = ps.total > 0 ? ((ps.total - ps.wrong - 0.5 * ps.hard) / ps.total) * 100 : 100;
          if ((ps.wrong > 0 || ps.hard > 0) && acc < lowestAcc) {
            lowestAcc = acc;
            weakest_part = partName;
          }
        }

        const sessionRecord = {
          session_id: String(session_id),
          date: now.toISOString(),
          deck: String(deck),
          mode: String(mode),
          total_cards: total,
          again_count: again,
          hard_count: hard,
          good_count: good,
          easy_count: easy,
          score_pct,
          duration_sec: Math.max(0, Math.round(Number(duration_sec) || 0)),
          weakest_part,
        };

        const existing = memory.sessions.find((session) => session.session_id === sessionRecord.session_id);
        if (!existing) memory.sessions.push(sessionRecord);
        const saveResult = existing ? { ok: true, queued: true } : reviews.commit(memory);
        const analysis = buildSessionAnalysis({
          sessionRecord: existing || sessionRecord,
          sessionResults: results,
          decks,
          memory,
          now,
        });

        return sendJson(res, 200, {
          ok: true,
          analysis,
          saveResult,
        });
      }

      if (method === 'GET' && pathname === '/api/analytics') {
        const settings = loadSettings(settingsPath);
        const decksDir = getActiveDecksDir(settings);
        const { decks } = loadDecksFromFolder(decksDir);
        const memory = loadDeckMemory(decks);
        const deckFilter = reqUrl.searchParams.get('deck') || '';
        const analytics = computeAnalytics({
          decks,
          memory,
          deckFilter,
          now: new Date(),
        });
        return sendJson(res, 200, {
          ...analytics,
          decksDir,
          memoryPath,
          availableDecks: decks.map((d) => ({ id: d.id, name: d.name })),
        });
      }

      if (method === 'POST' && (pathname === '/api/decks/drop' || pathname === '/api/decks/restore')) {
        const { id, expectedFolder } = await readJsonBody(req);
        if (typeof id !== 'string' || !id) return sendJson(res, 400, { error: 'A deck ID is required.' });
        const decksDir = getActiveDecksDir(loadSettings(settingsPath));
        if (expectedFolder !== decksDir) {
          return sendJson(res, 409, { error: 'The deck folder changed. Reload your decks and try again.' });
        }
        const deck = pathname === '/api/decks/drop' ? dropDeck(decksDir, id) : restoreDeck(decksDir, id);
        return sendJson(res, 200, { ok: true, deck });
      }

      if (method === 'POST' && pathname === '/api/decks/import') {
        const body = await readJsonBody(req);
        const { fileName, base64Data, collision } = body || {};
        if (!fileName || !base64Data) {
          return sendJson(res, 400, { error: 'fileName and base64Data are required' });
        }
        const settings = loadSettings(settingsPath);
        const decksDir = getActiveDecksDir(settings);
        const buffer = Buffer.from(base64Data, 'base64');
        const deck = importDeckFile(decksDir, fileName, buffer, collision);
        return sendJson(res, 200, {
          ok: true,
          deck: {
            id: deck.id,
            name: deck.name,
            fileName: deck.fileName,
            totalCards: deck.totalCards,
            partsList: deck.partsList,
          },
        });
      }

      if (method === 'GET' && pathname === '/api/settings') {
        const settings = loadSettings(settingsPath);
        return sendJson(res, 200, {
          settings,
          resolvedDecksDir: getActiveDecksDir(settings),
          defaultDecksDir,
          memoryPath,
        });
      }

      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        if (typeof body.decksDir === 'string' && body.decksDir.trim()) {
          const candidate = path.isAbsolute(body.decksDir.trim())
            ? path.normalize(body.decksDir.trim())
            : path.resolve(resolvedBase, body.decksDir.trim());
          if (!fs.existsSync(candidate)) {
            return sendJson(res, 400, {
              error: `Decks folder does not exist: ${candidate}`,
            });
          }
          if (!fs.statSync(candidate).isDirectory()) {
            return sendJson(res, 400, {
              error: `Decks path is not a folder: ${candidate}`,
            });
          }
        }
        const settings = saveSettings(settingsPath, body || {});
        return sendJson(res, 200, {
          ok: true,
          settings,
          resolvedDecksDir: getActiveDecksDir(settings),
          defaultDecksDir,
          memoryPath,
        });
      }

      if (method === 'GET' && pathname === '/api/memory/download') {
        reviews.sync();
        if (!fs.existsSync(readableMemoryPath(memoryPath))) {
          const memory = loadMemory(memoryPath);
          saveMemory(memoryPath, memory, [], backupsDir);
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="study_memory.xlsx"',
          'Cache-Control': 'no-store',
        });
        fs.createReadStream(readableMemoryPath(memoryPath)).pipe(res);
        return;
      }

      if (method === 'GET') {
        return serveStatic(pathname, res);
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, err.statusCode || 500, { error: err.message || 'Internal server error' });
    }
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        syncWorkbook();
        recoveryTimer = setInterval(syncWorkbook, 3500);
        recoveryTimer.unref();
        const addr = server.address();
        resolve({
          host: addr.address,
          port: addr.port,
          url: `http://${addr.address}:${addr.port}`,
        });
      });
    });
  }

  function stop() {
    clearInterval(recoveryTimer);
    return new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => {
        syncWorkbook();
        resolve();
      });
    });
  }

  function getState() {
    return {
      baseDir: resolvedBase,
      dataDir,
      backupsDir,
      memoryPath,
      settingsPath,
      defaultDecksDir,
      listening: server.listening,
      address: server.address(),
    };
  }

  return { server, start, stop, getState };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3847;
  const shouldOpen = process.argv.includes('--open');
  const app = createAppServer({ baseDir: __dirname, port, host: '127.0.0.1' });

  app
    .start()
    .then((info) => {
      console.log(`MyAnki offline server running at ${info.url}`);
      console.log(`Excel decks folder: ${path.join(__dirname, 'decks')}`);
      console.log(`Memory workbook:    ${path.join(__dirname, 'data', 'study_memory.xlsx')}`);
      if (shouldOpen) {
        openBrowserUrl(info.url);
      }
    })
    .catch((err) => {
      console.error(`Failed to start server on port ${port}:`, err.message);
      process.exit(1);
    });
}

module.exports = {
  createAppServer,
};
