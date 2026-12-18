'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { loadMemory, saveMemory, flushMemory } = require('./excelStore');
const { computeAnalytics } = require('./analytics');

function createReviewStore(memoryPath, backupsDir, getDecks) {
  const journal = path.join(path.dirname(memoryPath), 'study_reviews.recovery.json');
  let snapshot;
  let workbookCurrent = false;

  function load() {
    if (!fs.existsSync(journal)) return loadMemory(memoryPath);
    if (!snapshot) {
      try {
        snapshot = JSON.parse(fs.readFileSync(journal, 'utf8'));
        if (!Array.isArray(snapshot.cards) || !Array.isArray(snapshot.reviewLog) || !Array.isArray(snapshot.sessions)) {
          throw new Error('Invalid review journal');
        }
      } catch (error) {
        throw new Error('Could not open the review recovery file. The existing history has been preserved.', { cause: error });
      }
    }
    const current = structuredClone(snapshot);
    return {
      cardMemoryMap: new Map(current.cards),
      reviewLog: current.reviewLog,
      sessions: current.sessions,
    };
  }

  function commit(memory) {
    const updated = {
      cards: [...memory.cardMemoryMap],
      reviewLog: memory.reviewLog,
      sessions: memory.sessions,
    };
    const temporary = `${journal}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(updated), { flush: true });
    fs.renameSync(temporary, journal);
    snapshot = updated;
    workbookCurrent = false;
    return { ok: true, queued: true };
  }

  function sync() {
    if (!fs.existsSync(journal)) return flushMemory(memoryPath, backupsDir);
    if (!workbookCurrent) {
      const memory = load();
      const analytics = computeAnalytics({ decks: getDecks(), memory });
      saveMemory(memoryPath, memory, analytics.focusReportRows, backupsDir);
      workbookCurrent = true;
    }
    if (!flushMemory(memoryPath, backupsDir)) return false;
    fs.unlinkSync(journal);
    snapshot = undefined;
    workbookCurrent = false;
    return true;
  }

  return { load, commit, sync };
}

module.exports = { createReviewStore };
