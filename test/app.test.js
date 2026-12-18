'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');

const {
  scheduleCard,
  previewIntervals,
  formatInterval,
  isCardDue,
  DEFAULT_EASE,
  MIN_EASE,
  MAX_EASE,
} = require('../lib/sm2');
const {
  loadDecksFromFolder,
  loadMemory,
  saveMemory,
  computeCardId,
  importDeckFile,
} = require('../lib/excelStore');
const {
  computeCardWeakness,
  computeAnalytics,
  buildSessionAnalysis,
} = require('../lib/analytics');
const { createAppServer } = require('../server');
const { createReviewStore } = require('../lib/reviewStore');

function makeTempDir(prefix = 'myanki-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeWorkbook(filePath, sheets) {
  const wb = XLSX.utils.book_new();
  for (const { name, aoa } of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  XLSX.writeFile(wb, filePath);
}

test('SM-2 scheduling handles again, hard, good, easy and ease bounds', () => {
  const now = new Date('2026-12-17T10:00:00.000Z');

  // First Good -> 1d, Second Good -> 6d, Third Good -> round(6 * 2.5) = 15d
  const g1 = scheduleCard({}, 'good', now);
  assert.equal(g1.interval_days, 1);
  assert.equal(g1.repetitions, 1);
  assert.equal(g1.status, 'review');
  assert.equal(g1.requeueInSession, false);
  assert.equal(g1.label, '1d');

  const g2 = scheduleCard(g1, 'good', now);
  assert.equal(g2.interval_days, 6);
  assert.equal(g2.repetitions, 2);

  const g3 = scheduleCard(g2, 'good', now);
  assert.equal(g3.interval_days, 15);
  assert.equal(g3.repetitions, 3);

  // Again resets reps & interval, lowers ease, re-queues
  const again = scheduleCard(g3, 'again', now);
  assert.equal(again.interval_days, 0);
  assert.equal(again.repetitions, 0);
  assert.equal(again.status, 'relearning');
  assert.equal(again.requeueInSession, true);
  assert.equal(again.ease_factor, 2.3);
  assert.equal(again.label, '10m');

  // Bounds check
  const minBound = scheduleCard({ ease_factor: MIN_EASE }, 'again', now);
  assert.equal(minBound.ease_factor, MIN_EASE);
  const maxBound = scheduleCard({ ease_factor: MAX_EASE }, 'easy', now);
  assert.equal(maxBound.ease_factor, MAX_EASE);

  // Hard on new card -> 12h (0.5d); Easy on new card -> 4d
  const hardNew = scheduleCard({}, 'hard', now);
  assert.equal(hardNew.interval_days, 0.5);
  assert.equal(formatInterval(hardNew.interval_days), '12h');
  const easyNew = scheduleCard({}, 'easy', now);
  assert.equal(easyNew.interval_days, 4);
  assert.equal(easyNew.ease_factor, DEFAULT_EASE + 0.15);

  const previews = previewIntervals({}, now);
  assert.equal(previews.again.label, '10m');
  assert.equal(previews.hard.label, '12h');
  assert.equal(previews.good.label, '1d');
  assert.equal(previews.easy.label, '4d');

  // Due check
  assert.equal(isCardDue({ status: 'new' }, now), false);
  assert.equal(isCardDue(g1, now), false);
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  assert.equal(isCardDue(g1, tomorrow), true);
});

test('Excel deck loader supports 2-col, headerless, 3-col, multi-tab, CSV, Arabic, and ignores ~$ temp files', () => {
  const dir = makeTempDir();
  try {
    // 1. Standard 2-column with auto-chunking (>10 rows)
    const rows2Col = [['Question', 'Answer']];
    for (let i = 1; i <= 12; i += 1) {
      rows2Col.push([`Q${i}?\nLine2`, `Ans ${i}`]);
    }
    writeWorkbook(path.join(dir, 'TwoCol.xlsx'), [{ name: 'Sheet1', aoa: rows2Col }]);

    // 2. Headerless 2-column + Arabic
    writeWorkbook(path.join(dir, 'Headerless.xlsx'), [
      {
        name: 'Sheet1',
        aoa: [
          ['ما هو التكرار المتباعد؟', 'أسلوب للمراجعة على فترات متزايدة'],
          ['What is RAM?', 'Volatile memory'],
        ],
      },
    ]);

    // 3. 3-column with Part
    writeWorkbook(path.join(dir, 'ThreeCol.xlsx'), [
      {
        name: 'Main',
        aoa: [
          ['question', 'answer', 'part'],
          ['Define ATP', 'Energy currency of the cell', 'Biochemistry'],
          ['Define DNA', 'Genetic blueprint', 'Genetics'],
        ],
      },
    ]);

    // 4. Multi-tab workbook
    writeWorkbook(path.join(dir, 'MultiTab.xlsx'), [
      { name: 'Chapter 1', aoa: [['Q', 'A'], ['Q1', 'A1']] },
      { name: 'Chapter 2', aoa: [['Q', 'A'], ['Q2', 'A2']] },
    ]);

    // 5. CSV file
    fs.writeFileSync(path.join(dir, 'Vocab.csv'), 'question,answer,part\nBonjour,Hello,French\n', 'utf8');

    // 6. Temporary Excel lock file (~$) should be ignored
    fs.writeFileSync(path.join(dir, '~$TwoCol.xlsx'), 'lock', 'utf8');

    const { decks, warnings } = loadDecksFromFolder(dir);
    assert.equal(warnings.length, 0);
    assert.equal(decks.length, 5);

    const twoCol = decks.find((d) => d.name === 'TwoCol');
    assert.equal(twoCol.totalCards, 12);
    assert.equal(twoCol.cards[0].question, 'Q1?\nLine2');
    assert.equal(twoCol.cards[0].part, 'Part 1 (Q1-Q10)');
    assert.equal(twoCol.cards[10].part, 'Part 2 (Q11-Q12)');

    const headerless = decks.find((d) => d.name === 'Headerless');
    assert.equal(headerless.totalCards, 2);
    assert.equal(headerless.cards[0].question, 'ما هو التكرار المتباعد؟');

    const threeCol = decks.find((d) => d.name === 'ThreeCol');
    assert.deepEqual(threeCol.partsList, ['Biochemistry', 'Genetics']);

    const multiTab = decks.find((d) => d.name === 'MultiTab');
    assert.deepEqual(multiTab.partsList, ['Chapter 1', 'Chapter 2']);

    const vocab = decks.find((d) => d.name === 'Vocab');
    assert.equal(vocab.totalCards, 1);
    assert.equal(vocab.cards[0].part, 'French');

    // Stable card IDs
    const id1 = computeCardId('TwoCol.xlsx', 'Sheet1', 'Q1?\nLine2', 0);
    const id2 = computeCardId('TwoCol.xlsx', 'Sheet1', '  Q1?\r\nLine2 ', 0);
    assert.equal(id1, id2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Atomic study_memory.xlsx persistence saves and reloads all 4 sheets plus daily backup', () => {
  const dir = makeTempDir();
  try {
    const memoryPath = path.join(dir, 'data', 'study_memory.xlsx');
    const backupsDir = path.join(dir, 'data', 'backups');

    const mem = loadMemory(memoryPath);
    mem.cardMemoryMap.set('abc123def456', {
      card_id: 'abc123def456',
      deck: 'Bio',
      part: 'Cells',
      question: 'Powerhouse?',
      answer: 'Mitochondria',
      status: 'relearning',
      total_attempts: 3,
      correct_count: 1,
      hard_count: 0,
      wrong_count: 2,
      accuracy_pct: 33,
      current_streak: 0,
      lapses: 2,
      repetitions: 0,
      ease_factor: 2.1,
      interval_days: 0,
      last_rating: 'again',
      last_reviewed: '2026-12-17T10:00:00.000Z',
      next_due: '2026-12-17T10:10:00.000Z',
      weakness_score: 76,
      needs_focus: true,
    });
    mem.reviewLog.push({
      timestamp: '2026-12-17T10:00:00.000Z',
      session_id: 'sess_1',
      mode: 'exam',
      deck: 'Bio',
      part: 'Cells',
      card_id: 'abc123def456',
      question: 'Powerhouse?',
      rating: 'again',
      is_wrong: true,
      response_time_sec: 5,
      prev_interval: 1,
      new_interval: 0,
    });
    mem.sessions.push({
      session_id: 'sess_1',
      date: '2026-12-17T10:05:00.000Z',
      deck: 'Bio',
      mode: 'exam',
      total_cards: 1,
      again_count: 1,
      hard_count: 0,
      good_count: 0,
      easy_count: 0,
      score_pct: 0,
      duration_sec: 12,
      weakest_part: 'Cells',
    });

    const saveRes = saveMemory(
      memoryPath,
      mem,
      [
        {
          rank: 1,
          report_type: 'Part',
          priority: 'Critical Focus',
          deck: 'Bio',
          part: 'Cells',
          question: '[All cards in Cells]',
          weakness_score: 76,
          accuracy_pct: 33,
          wrong_count: 2,
          attempts: 3,
          recent_trend: '1 weak / 1 cards',
          recommendation: 'Focus on Cells',
        },
      ],
      backupsDir
    );

    assert.equal(saveRes.ok, true);
    assert.equal(fs.existsSync(memoryPath), true);

    const wb = XLSX.readFile(memoryPath);
    assert.deepEqual(wb.SheetNames, ['Card_Memory', 'Review_Log', 'Session_Summary', 'Focus_Report']);

    const reloaded = loadMemory(memoryPath);
    assert.equal(reloaded.cardMemoryMap.get('abc123def456').wrong_count, 2);
    assert.equal(reloaded.cardMemoryMap.get('abc123def456').needs_focus, true);
    assert.equal(reloaded.reviewLog.length, 1);
    assert.equal(reloaded.sessions.length, 1);
    assert.equal(reloaded.focusReport.length, 1);

    const backups = fs.readdirSync(backupsDir);
    assert.equal(backups.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Analytics detects leeches, regressions, part priority rankings, and focus recommendations', () => {
  const now = new Date('2026-12-17T12:00:00.000Z');
  const decks = [
    {
      id: 'd1',
      name: 'Anatomy',
      fileName: 'Anatomy.xlsx',
      cards: [
        { card_id: 'c_leech', deck: 'Anatomy', part: 'Neuro', question: 'Cranial Nerve VII?', answer: 'Facial nerve' },
        { card_id: 'c_regress', deck: 'Anatomy', part: 'Neuro', question: 'Cranial Nerve X?', answer: 'Vagus nerve' },
        { card_id: 'c_master', deck: 'Anatomy', part: 'Bones', question: 'Longest bone?', answer: 'Femur' },
      ],
    },
  ];

  const cardMemoryMap = new Map([
    [
      'c_leech',
      {
        card_id: 'c_leech',
        status: 'relearning',
        total_attempts: 4,
        correct_count: 1,
        hard_count: 0,
        wrong_count: 3,
        current_streak: 0,
        lapses: 3,
        ease_factor: 1.7,
        interval_days: 0,
        last_rating: 'again',
        next_due: '2026-12-17T11:00:00.000Z',
      },
    ],
    [
      'c_regress',
      {
        card_id: 'c_regress',
        status: 'relearning',
        total_attempts: 3,
        correct_count: 2,
        hard_count: 0,
        wrong_count: 1,
        current_streak: 0,
        lapses: 1,
        ease_factor: 2.3,
        interval_days: 0,
        last_rating: 'again',
        next_due: '2026-12-17T11:00:00.000Z',
      },
    ],
    [
      'c_master',
      {
        card_id: 'c_master',
        status: 'review',
        total_attempts: 3,
        correct_count: 3,
        hard_count: 0,
        wrong_count: 0,
        current_streak: 3,
        lapses: 0,
        ease_factor: 2.65,
        interval_days: 14,
        last_rating: 'easy',
        next_due: '2026-12-31T12:00:00.000Z',
      },
    ],
  ]);

  const reviewLog = [
    { timestamp: '2026-12-10T10:00:00.000Z', session_id: 's1', card_id: 'c_leech', deck: 'Anatomy', part: 'Neuro', rating: 'again' },
    { timestamp: '2026-12-11T10:00:00.000Z', session_id: 's2', card_id: 'c_leech', deck: 'Anatomy', part: 'Neuro', rating: 'again' },
    { timestamp: '2026-12-12T10:00:00.000Z', session_id: 's3', card_id: 'c_leech', deck: 'Anatomy', part: 'Neuro', rating: 'good' },
    { timestamp: '2026-12-17T10:00:00.000Z', session_id: 's4', card_id: 'c_leech', deck: 'Anatomy', part: 'Neuro', rating: 'again' },

    { timestamp: '2026-12-10T10:00:00.000Z', session_id: 's1', card_id: 'c_regress', deck: 'Anatomy', part: 'Neuro', rating: 'good' },
    { timestamp: '2026-12-12T10:00:00.000Z', session_id: 's3', card_id: 'c_regress', deck: 'Anatomy', part: 'Neuro', rating: 'good' },
    { timestamp: '2026-12-17T10:00:00.000Z', session_id: 's4', card_id: 'c_regress', deck: 'Anatomy', part: 'Neuro', rating: 'again' },

    { timestamp: '2026-12-10T10:00:00.000Z', session_id: 's1', card_id: 'c_master', deck: 'Anatomy', part: 'Bones', rating: 'good' },
    { timestamp: '2026-12-12T10:00:00.000Z', session_id: 's3', card_id: 'c_master', deck: 'Anatomy', part: 'Bones', rating: 'good' },
    { timestamp: '2026-12-17T10:00:00.000Z', session_id: 's4', card_id: 'c_master', deck: 'Anatomy', part: 'Bones', rating: 'easy' },
  ];

  const leechW = computeCardWeakness(cardMemoryMap.get('c_leech'), reviewLog.filter((r) => r.card_id === 'c_leech'), now);
  assert.equal(leechW.isLeech, true);
  assert.equal(leechW.needsFocus, true);

  const regressW = computeCardWeakness(cardMemoryMap.get('c_regress'), reviewLog.filter((r) => r.card_id === 'c_regress'), now);
  assert.equal(regressW.isRegressing, true);
  assert.equal(regressW.needsFocus, true);

  const analytics = computeAnalytics({
    decks,
    memory: {
      cardMemoryMap,
      reviewLog,
      sessions: [
        { session_id: 's1', date: '2026-12-10T10:05:00.000Z', deck: 'Anatomy', mode: 'exam', total_cards: 3, again_count: 1, hard_count: 0, good_count: 2, easy_count: 0, score_pct: 67 },
        { session_id: 's4', date: '2026-12-17T10:05:00.000Z', deck: 'Anatomy', mode: 'exam', total_cards: 3, again_count: 2, hard_count: 0, good_count: 0, easy_count: 1, score_pct: 33 },
      ],
    },
    now,
  });

  assert.equal(analytics.kpis.leechCount, 1);
  assert.equal(analytics.kpis.regressingCount, 1);
  assert.equal(analytics.partsRanking[0].part, 'Neuro');
  assert.equal(analytics.partsRanking[0].priority, 'Critical Focus');
  assert.equal(analytics.partsRanking[1].part, 'Bones');
  assert.equal(analytics.partsRanking[1].priority, 'Mastered');
  assert.ok(analytics.focusSummary.some((s) => s.includes('Neuro')));

  const sessAnalysis = buildSessionAnalysis({
    sessionRecord: { session_id: 's4', deck: 'Anatomy', score_pct: 33 },
    sessionResults: [
      { card_id: 'c_leech', part: 'Neuro', question: 'Cranial Nerve VII?', rating: 'again' },
      { card_id: 'c_regress', part: 'Neuro', question: 'Cranial Nerve X?', rating: 'again' },
    ],
    decks,
    memory: { cardMemoryMap, reviewLog, sessions: [{ session_id: 's1', deck: 'Anatomy', score_pct: 67 }] },
    now,
  });
  assert.equal(sessAnalysis.historicalAvgPct, 67);
  assert.equal(sessAnalysis.deltaPct, -34);
  assert.equal(sessAnalysis.chronicMisses.length, 1);
  assert.equal(sessAnalysis.firstTimeMisses.length, 1);
});

test('HTTP server API end-to-end flow persists Excel memory and serves offline assets', async () => {
  const baseDir = makeTempDir();
  fs.mkdirSync(path.join(baseDir, 'decks'), { recursive: true });
  fs.mkdirSync(path.join(baseDir, 'public'), { recursive: true });

  // Copy real public files for static serving & traversal checks
  for (const fname of ['index.html', 'styles.css', 'app.js', 'local.js', 'motion.js', 'decks.js', 'insights.js']) {
    fs.copyFileSync(path.join(__dirname, '..', 'public', fname), path.join(baseDir, 'public', fname));
  }

  writeWorkbook(path.join(baseDir, 'decks', 'Physics.xlsx'), [
    {
      name: 'Mechanics',
      aoa: [
        ['question', 'answer'],
        ['F = ?', 'm * a'],
        ['Unit of Force?', 'Newton'],
      ],
    },
  ]);

  const app = createAppServer({ baseDir, port: 0, host: '127.0.0.1' });
  const info = await app.start();

  try {
    const health = await (await fetch(`${info.url}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.totalDecks, 1);
    assert.equal(health.totalCards, 2);

    const decksRes = await (await fetch(`${info.url}/api/decks`)).json();
    assert.equal(decksRes.decks[0].newCount, 2);
    const deckId = decksRes.decks[0].id;

    const queueRes = await (await fetch(`${info.url}/api/study-queue?deck=${deckId}&mode=spaced`)).json();
    assert.equal(queueRes.cards.length, 2);

    // Review first card as 'again', second as 'good'
    const c1 = queueRes.cards[0];
    const c2 = queueRes.cards[1];
    const r1 = await (
      await fetch(`${info.url}/api/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          card_id: c1.card_id,
          deck: c1.deck,
          part: c1.part,
          question: c1.question,
          answer: c1.answer,
          rating: 'again',
          mode: 'spaced',
          session_id: 'sess_api_1',
        }),
      })
    ).json();
    assert.equal(r1.ok, true);
    assert.equal(r1.requeueInSession, true);

    const r2 = await (
      await fetch(`${info.url}/api/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          card_id: c2.card_id,
          deck: c2.deck,
          part: c2.part,
          question: c2.question,
          answer: c2.answer,
          rating: 'good',
          mode: 'spaced',
          session_id: 'sess_api_1',
        }),
      })
    ).json();
    assert.equal(r2.ok, true);
    assert.equal(r2.requeueInSession, false);

    // Retrying a request with the same ID must apply only one rating. Undo restores the previous schedule.
    const trial = { ...c2, rating: 'easy', session_id: 'sess_api_1', attempt_id: 'retryable-review' };
    const post = async (route, body) => {
      const response = await fetch(`${info.url}${route}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const original = await post('/api/review', trial);
    const retried = await post('/api/review', trial);
    assert.equal(original.card.total_attempts, 2);
    assert.equal(retried.card.total_attempts, 2);
    assert.equal((await post('/api/review/undo', trial)).ok, true);
    assert.equal((await post('/api/review/undo', trial)).ok, true);
    const restored = await (await fetch(`${info.url}/api/study-queue?deck=${deckId}&mode=exam`)).json();
    assert.equal(restored.cards.find((card) => card.card_id === c2.card_id).mem.total_attempts, 1);

    // Save session summary
    const sessRes = await (
      await fetch(`${info.url}/api/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: 'sess_api_1',
          deck: 'Physics',
          mode: 'spaced',
          total_cards: 2,
          again_count: 1,
          hard_count: 0,
          good_count: 1,
          easy_count: 0,
          duration_sec: 10,
          results: [
            { card_id: c1.card_id, part: c1.part, question: c1.question, rating: 'again' },
            { card_id: c2.card_id, part: c2.part, question: c2.question, rating: 'good' },
          ],
        }),
      })
    ).json();
    assert.equal(sessRes.ok, true);
    assert.equal(sessRes.analysis.session.score_pct, 50);

    // Analytics reflects the miss
    const analytics = await (await fetch(`${info.url}/api/analytics`)).json();
    assert.equal(analytics.kpis.totalReviews, 2);
    assert.equal(analytics.focusQuestions.length, 1);
    assert.equal(analytics.focusQuestions[0].card_id, c1.card_id);

    // Settings persistence
    const putSettings = await (
      await fetch(`${info.url}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'sepia', fontSize: 26, shuffle: true }),
      })
    ).json();
    assert.equal(putSettings.settings.theme, 'sepia');
    assert.equal(putSettings.settings.fontSize, 26);
    assert.equal(putSettings.settings.shuffle, true);

    // Import CSV deck via API
    const csvB64 = Buffer.from('question,answer\nH2O,Water\n', 'utf8').toString('base64');
    const imp = await (
      await fetch(`${info.url}/api/decks/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: 'Chemistry.csv', base64Data: csvB64 }),
      })
    ).json();
    assert.equal(imp.ok, true);
    assert.equal(imp.deck.totalCards, 1);

    // Dropping and restoring an existing deck keeps its workbook and review history.
    const drop = await post('/api/decks/drop', { id: deckId, expectedFolder: decksRes.decksDir });
    assert.equal(fs.existsSync(path.join(baseDir, 'decks', 'Physics.xlsx')), false);
    const dropped = await (await fetch(`${info.url}/api/decks`)).json();
    assert.equal(dropped.decks.some((deck) => deck.id === deckId), false);
    assert.equal(dropped.removedDecks[0].id, drop.deck.id);
    const noQueue = await (await fetch(`${info.url}/api/study-queue?deck=${deckId}&mode=exam`)).json();
    assert.equal(noQueue.cards.length, 0);

    const conflicting = path.join(baseDir, 'decks', 'Physics.xlsx');
    const file = Buffer.from('existing replacement');
    fs.writeFileSync(conflicting, file);
    const blockedRestore = await fetch(`${info.url}/api/decks/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: drop.deck.id, expectedFolder: decksRes.decksDir }),
    });
    assert.equal(blockedRestore.status, 409);
    assert.deepEqual(fs.readFileSync(conflicting), file);
    fs.unlinkSync(conflicting);

    const restore = await post('/api/decks/restore', { id: drop.deck.id, expectedFolder: decksRes.decksDir });
    assert.equal(restore.deck.id, deckId);
    const restoredQueue = await (await fetch(`${info.url}/api/study-queue?deck=${deckId}&mode=exam`)).json();
    assert.equal(restoredQueue.cards.length, 2);
    assert.equal(restoredQueue.cards.find((card) => card.card_id === c1.card_id).mem.last_rating, 'again');

    // Download memory workbook
    const dlRes = await fetch(`${info.url}/api/memory/download`);
    assert.equal(dlRes.status, 200);

    // Static root and path-traversal block
    const rootRes = await fetch(`${info.url}/`);
    assert.equal(rootRes.status, 200);
    const travRes = await new Promise((resolve, reject) => {
      http.get(`${info.url}/..%5cpackage.json`, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ status: res.statusCode, body }));
      }).on('error', reject);
    });
    assert.ok(travRes.status === 403 || travRes.status === 404);
    assert.equal(travRes.body.includes('my-anki-offline'), false);
  } finally {
    await app.stop();
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
});

test('Frontend assets contain zero external http:// or https:// references', () => {
  const publicDir = path.join(__dirname, '..', 'public');
  for (const file of fs.readdirSync(publicDir)) {
    const content = fs.readFileSync(path.join(publicDir, file), 'utf8');
    assert.equal(/https?:\/\//i.test(content), false, `Found external URL in ${file}`);
  }
});

test('Workbook sync recovers consecutive reviews after a lock and restart', (t) => {
  const dir = makeTempDir();
  const memoryPath = path.join(dir, 'study_memory.xlsx');
  const rename = fs.renameSync;
  let locked = false;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (locked && to === memoryPath) throw Object.assign(new Error('Workbook in use'), { code: 'EBUSY' });
    return rename(from, to);
  });
  try {
    const store = createReviewStore(memoryPath, '', () => []);
    const initial = store.load();
    initial.reviewLog.push({ card_id: 'first', rating: 'good' });
    store.commit(initial);
    assert.equal(fs.existsSync(memoryPath), false);
    assert.equal(store.sync(), true);
    locked = true;
    const second = store.load();
    second.reviewLog.push({ card_id: 'second', rating: 'hard' });
    store.commit(second);
    assert.equal(store.sync(), false);
    const third = store.load();
    third.reviewLog.push({ card_id: 'third', rating: 'easy' });
    store.commit(third);
    assert.equal(store.sync(), false);

    const restarted = createReviewStore(memoryPath, '', () => []);
    assert.deepEqual(restarted.load().reviewLog.map((r) => r.card_id), ['first', 'second', 'third']);
    locked = false;
    assert.equal(restarted.sync(), true);
    assert.deepEqual(loadMemory(memoryPath).reviewLog.map((r) => r.card_id), ['first', 'second', 'third']);
    assert.equal(fs.existsSync(path.join(dir, 'study_reviews.recovery.json')), false);
  } finally {
    mock.mock.restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Imports preserve existing files and explicit card IDs survive edits and renames', () => {
  const dir = makeTempDir();
  try {
    const filename = 'Original.csv';
    const initial = Buffer.from('question,answer,card_id\nFirst question,Answer,study-example\n');
    const imported = importDeckFile(dir, filename, initial);
    assert.throws(() => importDeckFile(dir, filename, initial), { statusCode: 409 });
    assert.throws(() => importDeckFile(dir, filename, Buffer.from('question,answer\n'), 'replace'), /No valid/);
    assert.deepEqual(fs.readFileSync(path.join(dir, filename)), initial);
    const copy = importDeckFile(dir, filename, Buffer.from('question,answer\nAnother question,Answer\n'), 'keep');
    assert.equal(copy.fileName, 'Original (2).csv');

    fs.renameSync(path.join(dir, filename), path.join(dir, 'Renamed.csv'));
    importDeckFile(dir, 'Renamed.csv', Buffer.from('question,answer,card_id\nUpdated prompt,Answer,study-example\n'), 'replace');
    const renamed = loadDecksFromFolder(dir).decks.find((deck) => deck.name === 'Renamed');
    assert.equal(renamed.cards[0].card_id, imported.cards[0].card_id);
    assert.equal(renamed.cards[0].question, 'Updated prompt');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
