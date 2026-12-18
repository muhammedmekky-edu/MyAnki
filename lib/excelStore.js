'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('xlsx');

const SUPPORTED_EXTS = new Set(['.xlsx', '.xls', '.csv']);
const deckCache = new Map();
const DEFAULT_SHEET_NAMES = new Set(['sheet1', 'sheet', 'ورقة1', 'ورقه1']);

const QUESTION_ALIASES = new Set([
  'question',
  'questions',
  'q',
  'front',
  'prompt',
  'term',
  'سؤال',
  'السؤال',
]);

const ANSWER_ALIASES = new Set([
  'answer',
  'answers',
  'a',
  'back',
  'definition',
  'solution',
  'إجابة',
  'الإجابة',
  'اجابة',
  'الاجابة',
]);

const PART_ALIASES = new Set([
  'part',
  'parts',
  'topic',
  'topics',
  'chapter',
  'section',
  'category',
  'unit',
  'module',
  'tag',
  'جزء',
  'الجزء',
  'فصل',
  'موضوع',
  'قسم',
]);

function normalizeCellText(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();
}

function normalizeHeader(val) {
  return normalizeCellText(val).toLowerCase().replace(/[\s_-]+/g, '');
}

function computeCardId(fileName, sheetName, question, dupIndex = 0) {
  const base = `${String(fileName || '').toLowerCase()}::${String(sheetName || '').toLowerCase()}::${normalizeCellText(question).toLowerCase()}`;
  const key = dupIndex > 0 ? `${base}::#${dupIndex}` : base;
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
}

function detectColumns(firstRow = []) {
  let qCol = -1;
  let aCol = -1;
  let pCol = -1;
  let idCol = -1;

  for (let i = 0; i < firstRow.length; i += 1) {
    const h = normalizeHeader(firstRow[i]);
    if (!h) continue;
    if (qCol === -1 && QUESTION_ALIASES.has(h)) {
      qCol = i;
    } else if (aCol === -1 && ANSWER_ALIASES.has(h)) {
      aCol = i;
    } else if (pCol === -1 && PART_ALIASES.has(h)) {
      pCol = i;
    } else if (idCol === -1 && (h === 'cardid' || h === 'id')) {
      idCol = i;
    }
  }

  if (qCol !== -1 && aCol !== -1) {
    return { hasHeader: true, qCol, aCol, pCol, idCol };
  }

  // Fallback: headerless 2-column (or 3-column) sheet
  return { hasHeader: false, qCol: 0, aCol: 1, pCol: firstRow.length >= 3 ? 2 : -1 };
}

function parseWorkbookToDeck(filePath, fileName, buffer) {
  const ext = path.extname(fileName).toLowerCase();
  const deckName = path.basename(fileName, ext);
  const deckId = crypto.createHash('sha1').update(fileName.toLowerCase()).digest('hex').slice(0, 10);

  let wb;
  if (ext === '.csv') {
    const rawCsv = (buffer ? buffer.toString('utf8') : fs.readFileSync(filePath, 'utf8')).replace(/^\uFEFF/, '');
    wb = XLSX.read(rawCsv, { type: 'string' });
  } else {
    wb = XLSX.read(buffer || fs.readFileSync(filePath), { type: 'buffer', cellText: true, cellDates: false });
  }

  const nonEmptySheets = [];
  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });
    if (rows.length === 0) continue;

    const { hasHeader, qCol, aCol, pCol, idCol = -1 } = detectColumns(rows[0]);
    const startIdx = hasHeader ? 1 : 0;
    const parsedRows = [];
    for (let r = startIdx; r < rows.length; r += 1) {
      const row = rows[r] || [];
      const question = normalizeCellText(row[qCol]);
      const answer = normalizeCellText(row[aCol]);
      if (!question && !answer) continue;
      if (!question || !answer) continue;
      const explicitPart = pCol >= 0 ? normalizeCellText(row[pCol]) : '';
      const explicitId = idCol >= 0 ? normalizeCellText(row[idCol]) : '';
      parsedRows.push({ question, answer, explicitPart, explicitId });
    }
    if (parsedRows.length > 0) {
      nonEmptySheets.push({ sheetName, parsedRows, hasHeader });
    }
  }

  const cards = [];
  const partSet = new Set();
  const isMultiSheet = nonEmptySheets.length > 1;

  for (const sheet of nonEmptySheets) {
    const { sheetName, parsedRows } = sheet;
    const sheetLower = sheetName.trim().toLowerCase();
    const isDefaultSheetName = DEFAULT_SHEET_NAMES.has(sheetLower);
    const anyExplicitPart = parsedRows.some((r) => Boolean(r.explicitPart));
    const shouldAutoChunk = !isMultiSheet && !anyExplicitPart && parsedRows.length > 10;

    const dupTracker = new Map();

    parsedRows.forEach((row, idx) => {
      let part = row.explicitPart;
      if (!part) {
        if (isMultiSheet) {
          part = sheetName;
        } else if (shouldAutoChunk) {
          const chunkIdx = Math.floor(idx / 10);
          const startNum = chunkIdx * 10 + 1;
          const endNum = Math.min(parsedRows.length, (chunkIdx + 1) * 10);
          part = `Part ${chunkIdx + 1} (Q${startNum}-Q${endNum})`;
        } else {
          part = isDefaultSheetName ? 'General' : sheetName;
        }
      }

      const dupKey = `${sheetName.toLowerCase()}::${row.question.toLowerCase()}`;
      const dupCount = dupTracker.get(dupKey) || 0;
      dupTracker.set(dupKey, dupCount + 1);

      const legacyId = computeCardId(fileName, sheetName, row.question, dupCount);
      const card_id = row.explicitId
        ? 'id_' + crypto.createHash('sha256').update(row.explicitId).digest('hex').slice(0, 24)
        : legacyId;
      partSet.add(part);
      cards.push({
        card_id,
        ...(row.explicitId && { legacyId }),
        deck: deckName,
        deckId,
        fileName,
        sheetName,
        part,
        question: row.question,
        answer: row.answer,
        rowIndex: idx + 1,
      });
    });
  }

  if (new Set(cards.map((card) => card.card_id)).size !== cards.length) {
    throw new Error('The card_id column contains duplicates. Use a unique ID for every card.');
  }

  return {
    id: deckId,
    name: deckName,
    fileName,
    filePath,
    format: ext.replace('.', '').toUpperCase(),
    totalCards: cards.length,
    partsList: [...partSet],
    cards,
  };
}

function loadDecksFromFolder(decksDir) {
  const warnings = [];
  const decks = [];

  if (!decksDir || !fs.existsSync(decksDir)) {
    return { decks, warnings };
  }

  const entries = fs.readdirSync(decksDir, { withFileTypes: true });
  const files = entries
    .filter((ent) => ent.isFile() && !ent.name.startsWith('~$') && !ent.name.startsWith('.'))
    .map((ent) => ent.name)
    .filter((name) => SUPPORTED_EXTS.has(path.extname(name).toLowerCase()))
    .sort((a, b) => a.localeCompare(b));

  const seenIds = new Set();
  const livePaths = new Set(files.map((file) => path.join(decksDir, file)));
  for (const key of deckCache.keys()) {
    if (path.dirname(key) === decksDir && !livePaths.has(key)) deckCache.delete(key);
  }
  for (const fileName of files) {
    const fullPath = path.join(decksDir, fileName);
    try {
      const stat = fs.statSync(fullPath);
      const signature = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      const cached = deckCache.get(fullPath);
      const deck = cached?.signature === signature ? cached.deck : parseWorkbookToDeck(fullPath, fileName);
      deckCache.set(fullPath, { signature, deck });
      if (deck.cards.some((card) => seenIds.has(card.card_id))) {
        throw new Error('A card ID is already in another deck. Card IDs must be unique across the folder.');
      }
      if (deck.totalCards === 0) {
        warnings.push(`"${fileName}" has no valid [question, answer] rows.`);
      } else {
        decks.push(deck);
        deck.cards.forEach((card) => seenIds.add(card.card_id));
      }
    } catch (err) {
      warnings.push(`Failed to read "${fileName}": ${err.message}`);
    }
  }

  return { decks, warnings };
}

function removedDecksDir(decksDir) {
  const archive = path.join(decksDir, '.myanki-removed');
  const stat = fs.lstatSync(archive, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('The removed-decks folder is unavailable.');
  return archive;
}

function listRemovedDecks(decksDir) {
  const archive = removedDecksDir(decksDir);
  if (!fs.existsSync(archive)) return [];
  const removed = [];
  for (const entry of fs.readdirSync(archive, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f-]{36}$/.test(entry.name)) continue;
    const folder = path.join(archive, entry.name);
    const files = fs.readdirSync(folder, { withFileTypes: true })
      .filter((file) => file.isFile() && SUPPORTED_EXTS.has(path.extname(file.name).toLowerCase()));
    if (files.length !== 1) continue;
    const fileName = files[0].name;
    removed.push({ id: entry.name, fileName, name: path.basename(fileName, path.extname(fileName)) });
  }
  return removed.sort((a, b) => a.name.localeCompare(b.name));
}

function dropDeck(decksDir, deckId) {
  const { decks } = loadDecksFromFolder(decksDir);
  const deck = decks.find((item) => item.id === deckId);
  if (!deck) throw Object.assign(new Error('This deck is no longer in the library.'), { statusCode: 404 });
  const id = crypto.randomUUID();
  const folder = path.join(removedDecksDir(decksDir), id);
  fs.mkdirSync(folder, { recursive: true });
  try {
    fs.renameSync(deck.filePath, path.join(folder, deck.fileName));
  } catch (error) {
    fs.rmdirSync(folder);
    if (['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) {
      throw new Error('The deck file could not be moved. Close it in Excel and try again.', { cause: error });
    }
    throw error;
  }
  deckCache.delete(deck.filePath);
  return { id, name: deck.name, fileName: deck.fileName };
}

function restoreDeck(decksDir, removedId) {
  const deck = listRemovedDecks(decksDir).find((item) => item.id === removedId);
  if (!deck) throw Object.assign(new Error('This deck is no longer in Removed decks.'), { statusCode: 404 });
  const destination = path.join(decksDir, deck.fileName);
  if (fs.lstatSync(destination, { throwIfNoEntry: false })) {
    throw Object.assign(new Error('A deck file with the same name already exists. Rename it before restoring this deck.'), { statusCode: 409 });
  }
  const folder = path.join(removedDecksDir(decksDir), deck.id);
  const source = path.join(folder, deck.fileName);
  const restored = parseWorkbookToDeck(source, deck.fileName);
  const occupied = new Set(loadDecksFromFolder(decksDir).decks.flatMap((item) =>
    item.cards.map((card) => card.card_id)));
  if (restored.cards.some((card) => occupied.has(card.card_id))) {
    throw Object.assign(new Error('Another deck already uses these card IDs.'), { statusCode: 409 });
  }
  fs.renameSync(source, destination);
  deckCache.delete(destination);
  try {
    fs.rmdirSync(folder);
  } catch {
    // The restored file is already back in the deck folder.
  }
  return { id: restored.id, name: restored.name };
}

function emptyMemory() {
  return {
    cardMemoryMap: new Map(),
    reviewLog: [],
    sessions: [],
    focusReport: [],
  };
}

function parseBool(v) {
  if (typeof v === 'boolean') return v;
  const s = String(v || '').trim().toLowerCase();
  return s === 'true' || s === 'yes' || s === '1';
}

function pendingMemoryPath(memoryPath) {
  return memoryPath.replace(/\.xlsx$/i, '') + '.recovery.xlsx';
}

function readableMemoryPath(memoryPath) {
  const recovery = pendingMemoryPath(memoryPath);
  return fs.existsSync(recovery) ? recovery : memoryPath;
}

function flushMemory(memoryPath, backupsDir) {
  const recovery = pendingMemoryPath(memoryPath);
  if (!fs.existsSync(recovery)) return true;
  try {
    fs.renameSync(recovery, memoryPath);
  } catch {
    return false;
  }
  maintainDailyBackup(memoryPath, backupsDir);
  return true;
}

function loadMemory(memoryPath) {
  if (memoryPath) memoryPath = readableMemoryPath(memoryPath);
  if (!memoryPath || !fs.existsSync(memoryPath)) {
    return emptyMemory();
  }

  try {
    const wb = XLSX.readFile(memoryPath, { cellText: true, cellDates: false });
    const cardMemoryMap = new Map();

    if (wb.Sheets.Card_Memory) {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets.Card_Memory, { defval: '' });
      for (const r of rows) {
        const cardId = String(r.card_id || '').trim();
        if (!cardId) continue;
        cardMemoryMap.set(cardId, {
          card_id: cardId,
          deck: String(r.deck || ''),
          part: String(r.part || ''),
          question: String(r.question || ''),
          answer: String(r.answer || ''),
          status: String(r.status || 'new'),
          total_attempts: Number(r.total_attempts) || 0,
          correct_count: Number(r.correct_count) || 0,
          hard_count: Number(r.hard_count) || 0,
          wrong_count: Number(r.wrong_count) || 0,
          accuracy_pct: Number(r.accuracy_pct) || 0,
          current_streak: Number(r.current_streak) || 0,
          lapses: Number(r.lapses) || 0,
          repetitions: Number(r.repetitions) || 0,
          ease_factor: Number(r.ease_factor) || 2.5,
          interval_days: Number(r.interval_days) || 0,
          last_rating: String(r.last_rating || ''),
          last_reviewed: String(r.last_reviewed || ''),
          next_due: String(r.next_due || ''),
          weakness_score: Number(r.weakness_score) || 0,
          needs_focus: parseBool(r.needs_focus),
        });
      }
    }

    const reviewLog = wb.Sheets.Review_Log
      ? XLSX.utils.sheet_to_json(wb.Sheets.Review_Log, { defval: '' }).map((r) => ({
          timestamp: String(r.timestamp || ''),
          session_id: String(r.session_id || ''),
          mode: String(r.mode || 'spaced'),
          deck: String(r.deck || ''),
          part: String(r.part || ''),
          card_id: String(r.card_id || ''),
          question: String(r.question || ''),
          rating: String(r.rating || ''),
          is_wrong: parseBool(r.is_wrong),
          response_time_sec: Number(r.response_time_sec) || 0,
          prev_interval: Number(r.prev_interval) || 0,
          new_interval: Number(r.new_interval) || 0,
          attempt_id: String(r.attempt_id || ''),
          previous_state: String(r.previous_state || ''),
        }))
      : [];

    const sessions = wb.Sheets.Session_Summary
      ? XLSX.utils.sheet_to_json(wb.Sheets.Session_Summary, { defval: '' }).map((r) => ({
          session_id: String(r.session_id || ''),
          date: String(r.date || ''),
          deck: String(r.deck || ''),
          mode: String(r.mode || 'spaced'),
          total_cards: Number(r.total_cards) || 0,
          again_count: Number(r.again_count) || 0,
          hard_count: Number(r.hard_count) || 0,
          good_count: Number(r.good_count) || 0,
          easy_count: Number(r.easy_count) || 0,
          score_pct: Number(r.score_pct) || 0,
          duration_sec: Number(r.duration_sec) || 0,
          weakest_part: String(r.weakest_part || ''),
        }))
      : [];

    const focusReport = wb.Sheets.Focus_Report
      ? XLSX.utils.sheet_to_json(wb.Sheets.Focus_Report, { defval: '' })
      : [];

    return { cardMemoryMap, reviewLog, sessions, focusReport };
  } catch (error) {
    throw new Error('Could not read study history. Restore a backup before continuing.', { cause: error });
  }
}

const CARD_MEMORY_HEADERS = [
  'card_id',
  'deck',
  'part',
  'question',
  'answer',
  'status',
  'total_attempts',
  'correct_count',
  'hard_count',
  'wrong_count',
  'accuracy_pct',
  'current_streak',
  'lapses',
  'repetitions',
  'ease_factor',
  'interval_days',
  'last_rating',
  'last_reviewed',
  'next_due',
  'weakness_score',
  'needs_focus',
];

const REVIEW_LOG_HEADERS = [
  'timestamp',
  'session_id',
  'mode',
  'deck',
  'part',
  'card_id',
  'question',
  'rating',
  'is_wrong',
  'response_time_sec',
  'prev_interval',
  'new_interval',
  'attempt_id',
  'previous_state',
];

const SESSION_SUMMARY_HEADERS = [
  'session_id',
  'date',
  'deck',
  'mode',
  'total_cards',
  'again_count',
  'hard_count',
  'good_count',
  'easy_count',
  'score_pct',
  'duration_sec',
  'weakest_part',
];

const FOCUS_REPORT_HEADERS = [
  'rank',
  'report_type',
  'priority',
  'deck',
  'part',
  'question',
  'weakness_score',
  'accuracy_pct',
  'wrong_count',
  'attempts',
  'recent_trend',
  'recommendation',
];

function makeStyledSheet(rows, headers, colWidths) {
  const ws = XLSX.utils.json_to_sheet(rows, { header: headers });
  ws['!cols'] = colWidths.map((wch) => ({ wch }));
  const lastRow = Math.max(1, rows.length + 1);
  const lastCol = XLSX.utils.encode_col(headers.length - 1);
  ws['!autofilter'] = { ref: `A1:${lastCol}${lastRow}` };
  return ws;
}

function maintainDailyBackup(memoryPath, backupsDir) {
  if (!backupsDir || !fs.existsSync(memoryPath)) return;
  try {
    fs.mkdirSync(backupsDir, { recursive: true });
    const today = new Date().toISOString().slice(0, 10);
    const backupFile = path.join(backupsDir, `study_memory_${today}.xlsx`);
    fs.copyFileSync(memoryPath, backupFile);

    const files = fs
      .readdirSync(backupsDir)
      .filter((f) => /^study_memory_\d{4}-\d{2}-\d{2}\.xlsx$/.test(f))
      .sort();
    while (files.length > 7) {
      const oldest = files.shift();
      try {
        fs.unlinkSync(path.join(backupsDir, oldest));
      } catch {
        // ignore cleanup error
      }
    }
  } catch {
    // backup failure should not block saving
  }
}

function saveMemory(memoryPath, memoryData, focusReportRows = [], backupsDir = '') {
  const dir = path.dirname(memoryPath);
  fs.mkdirSync(dir, { recursive: true });

  const cardRows = [...(memoryData.cardMemoryMap ? memoryData.cardMemoryMap.values() : [])].map((c) => ({
    card_id: c.card_id,
    deck: c.deck,
    part: c.part,
    question: c.question,
    answer: c.answer,
    status: c.status || 'new',
    total_attempts: Number(c.total_attempts) || 0,
    correct_count: Number(c.correct_count) || 0,
    hard_count: Number(c.hard_count) || 0,
    wrong_count: Number(c.wrong_count) || 0,
    accuracy_pct: Number(c.accuracy_pct) || 0,
    current_streak: Number(c.current_streak) || 0,
    lapses: Number(c.lapses) || 0,
    repetitions: Number(c.repetitions) || 0,
    ease_factor: Number(c.ease_factor) || 2.5,
    interval_days: Number(c.interval_days) || 0,
    last_rating: c.last_rating || '',
    last_reviewed: c.last_reviewed || '',
    next_due: c.next_due || '',
    weakness_score: Number(c.weakness_score) || 0,
    needs_focus: Boolean(c.needs_focus),
  }));

  const reviewRows = Array.isArray(memoryData.reviewLog) ? memoryData.reviewLog : [];
  const sessionRows = Array.isArray(memoryData.sessions) ? memoryData.sessions : [];
  const focusRows = Array.isArray(focusReportRows) ? focusReportRows : [];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    makeStyledSheet(cardRows, CARD_MEMORY_HEADERS, [14, 22, 20, 44, 44, 12, 14, 14, 12, 12, 13, 14, 10, 12, 12, 13, 12, 22, 22, 15, 12]),
    'Card_Memory'
  );
  XLSX.utils.book_append_sheet(
    wb,
    makeStyledSheet(reviewRows, REVIEW_LOG_HEADERS, [22, 18, 10, 22, 20, 14, 44, 10, 10, 16, 13, 13]),
    'Review_Log'
  );
  XLSX.utils.book_append_sheet(
    wb,
    makeStyledSheet(sessionRows, SESSION_SUMMARY_HEADERS, [18, 22, 22, 10, 12, 12, 12, 12, 12, 11, 13, 22]),
    'Session_Summary'
  );
  XLSX.utils.book_append_sheet(
    wb,
    makeStyledSheet(focusRows, FOCUS_REPORT_HEADERS, [8, 12, 16, 22, 20, 42, 15, 13, 12, 10, 22, 48]),
    'Focus_Report'
  );

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const tmpPath = path.join(dir, `.study_memory.${process.pid}.tmp.xlsx`);
  fs.writeFileSync(tmpPath, buffer, { flush: true });

  fs.renameSync(tmpPath, pendingMemoryPath(memoryPath));
  const synced = flushMemory(memoryPath, backupsDir);
  return {
    ok: true,
    locked: !synced,
    warning: synced ? '' : 'Reviews are saved locally. Close Excel to update the main workbook.',
  };
}

function importDeckFile(decksDir, fileName, buffer, collision = '') {
  if (!fileName || typeof fileName !== 'string') {
    throw new Error('Missing file name.');
  }
  const safeBase = path.basename(fileName).replace(/[<>:"/\\|?*]+/g, '_');
  const ext = path.extname(safeBase).toLowerCase();
  if (!SUPPORTED_EXTS.has(ext)) {
    throw new Error('Only .xlsx, .xls, and .csv files are supported.');
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  if (buffer.length > 15 * 1024 * 1024) {
    throw new Error('File exceeds the 15 MB limit.');
  }

  fs.mkdirSync(decksDir, { recursive: true });
  let finalName = safeBase;
  let targetPath = path.join(decksDir, finalName);
  if (fs.existsSync(targetPath)) {
    if (collision === 'keep') {
      const stem = path.basename(safeBase, path.extname(safeBase));
      for (let i = 2; fs.existsSync(targetPath); i += 1) {
        finalName = `${stem} (${i})${ext}`;
        targetPath = path.join(decksDir, finalName);
      }
    } else if (collision !== 'replace') {
      throw Object.assign(new Error('A deck with this filename already exists.'), { statusCode: 409 });
    }
  }
  const parsed = parseWorkbookToDeck(targetPath, finalName, buffer);
  if (parsed.totalCards === 0) {
    throw new Error('No valid [question, answer] rows found in the uploaded spreadsheet.');
  }
  const occupied = new Set(loadDecksFromFolder(decksDir).decks
    .filter((deck) => deck.fileName.toLowerCase() !== finalName.toLowerCase())
    .flatMap((deck) => deck.cards.map((card) => card.card_id)));
  if (parsed.cards.some((card) => occupied.has(card.card_id))) {
    throw new Error('The imported deck shares card IDs with another deck. Give the copied cards new IDs or replace the original deck.');
  }

  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, buffer, { flush: true });
  fs.renameSync(tmpPath, targetPath);
  deckCache.delete(targetPath);
  return parsed;
}

module.exports = {
  SUPPORTED_EXTS,
  normalizeCellText,
  computeCardId,
  parseWorkbookToDeck,
  loadDecksFromFolder,
  listRemovedDecks,
  dropDeck,
  restoreDeck,
  loadMemory,
  readableMemoryPath,
  flushMemory,
  saveMemory,
  importDeckFile,
};
