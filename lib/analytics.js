'use strict';

const { isCardDue } = require('./sm2');

function toDateKey(isoOrDate) {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function sortReviewsChronological(reviews = []) {
  return [...reviews].sort((a, b) => {
    const ta = Date.parse(a.timestamp || '') || 0;
    const tb = Date.parse(b.timestamp || '') || 0;
    return ta - tb;
  });
}

function computeCardWeakness(cardMem = {}, cardReviews = [], now = new Date()) {
  const totalAttempts = Number(cardMem.total_attempts) || 0;
  const wrongCount = Number(cardMem.wrong_count) || 0;
  const hardCount = Number(cardMem.hard_count) || 0;
  const correctCount = Number(cardMem.correct_count) || 0;
  const lapses = Number(cardMem.lapses) || 0;
  const easeFactor = Number.isFinite(Number(cardMem.ease_factor)) && Number(cardMem.ease_factor) > 0
    ? Number(cardMem.ease_factor)
    : 2.5;

  const chronological = sortReviewsChronological(cardReviews);
  const recentRatings = chronological.slice(-5).map((r) => r.rating);

  const isLeech = wrongCount >= 3 || lapses >= 3;

  // Regression: at least 2 prior good/easy answers before an 'again' in the last 2 reviews
  let isRegressing = false;
  if (chronological.length >= 3) {
    const lastTwo = chronological.slice(-2);
    const recentAgainIdx = lastTwo.findIndex((r) => r.rating === 'again');
    if (recentAgainIdx !== -1) {
      const cutoff = chronological.length - 2 + recentAgainIdx;
      const priorGoodOrEasy = chronological
        .slice(0, cutoff)
        .filter((r) => r.rating === 'good' || r.rating === 'easy').length;
      if (priorGoodOrEasy >= 2) {
        isRegressing = true;
      }
    }
  }

  if (totalAttempts === 0) {
    return {
      weaknessScore: 0,
      accuracyPct: 0,
      isLeech: false,
      isRegressing: false,
      needsFocus: false,
      recentRatings,
      reason: 'Not studied yet',
    };
  }

  // 1. Error rate (0-45)
  const errorRateComponent = Math.min(45, ((wrongCount + 0.5 * hardCount) / totalAttempts) * 45);

  // 2. Recency penalty (0-30) on newest 3 reviews
  const weights = [16, 9, 5];
  const newestFirst = [...chronological].reverse().slice(0, 3);
  let recencyComponent = 0;
  newestFirst.forEach((rev, idx) => {
    const w = weights[idx] || 0;
    if (rev.rating === 'again') recencyComponent += w;
    else if (rev.rating === 'hard') recencyComponent += 0.45 * w;
  });
  recencyComponent = Math.min(30, recencyComponent);

  // 3. Leech penalty (0-15)
  const leechComponent = Math.min(15, wrongCount * 4);

  // 4. Regression penalty (0-10)
  const regressionComponent = isRegressing ? 10 : 0;

  // 5. Ease / overdue bonus (0-10)
  let easeOverdueComponent = 0;
  if (easeFactor < 2.0) {
    easeOverdueComponent += Math.min(6, ((2.0 - easeFactor) / 0.7) * 6);
  }
  if (isCardDue(cardMem, now)) {
    easeOverdueComponent += 4;
  }

  const rawScore =
    errorRateComponent +
    recencyComponent +
    leechComponent +
    regressionComponent +
    easeOverdueComponent;
  const weaknessScore = Math.min(100, Math.max(0, Math.round(rawScore)));
  const accuracyPct = Math.round(((correctCount + 0.5 * hardCount) / totalAttempts) * 100);

  const needsFocus =
    totalAttempts > 0 &&
    (weaknessScore >= 40 || isLeech || isRegressing || cardMem.last_rating === 'again');

  const reasons = [];
  if (isLeech) reasons.push(`Missed ${wrongCount} times (leech)`);
  if (isRegressing) reasons.push('Recently forgotten after prior mastery');
  if (cardMem.last_rating === 'again' && !isRegressing) reasons.push('Missed on last attempt');
  if (accuracyPct < 65 && !reasons.length) reasons.push(`Low accuracy (${accuracyPct}%)`);
  if (!reasons.length && needsFocus) reasons.push('Needs reinforcement');
  if (!reasons.length) reasons.push(accuracyPct >= 85 ? 'Strong recall' : 'Stable');

  return {
    weaknessScore,
    accuracyPct,
    isLeech,
    isRegressing,
    needsFocus,
    recentRatings,
    reason: reasons.join('; '),
  };
}

function eligibleForFocus(weakness, memory) {
  return weakness.needsFocus || weakness.weaknessScore >= 30 ||
    Number(memory.wrong_count) > 0 || Number(memory.hard_count) > 0;
}

function computeStudyStreakDays(reviews = [], sessions = [], now = new Date()) {
  const days = new Set();
  for (const r of reviews) {
    const key = toDateKey(r.timestamp);
    if (key) days.add(key);
  }
  for (const s of sessions) {
    const key = toDateKey(s.date);
    if (key) days.add(key);
  }
  if (days.size === 0) return 0;

  let cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const todayKey = cursor.toISOString().slice(0, 10);
  if (!days.has(todayKey)) {
    cursor = new Date(cursor.getTime() - 24 * 60 * 60 * 1000);
    if (!days.has(cursor.toISOString().slice(0, 10))) {
      return 0;
    }
  }

  let streak = 0;
  while (days.has(cursor.toISOString().slice(0, 10))) {
    streak += 1;
    cursor = new Date(cursor.getTime() - 24 * 60 * 60 * 1000);
  }
  return streak;
}

function buildReviewsByCard(reviewLog = []) {
  const map = new Map();
  for (const rev of reviewLog) {
    if (!rev || !rev.card_id) continue;
    if (!map.has(rev.card_id)) map.set(rev.card_id, []);
    map.get(rev.card_id).push(rev);
  }
  return map;
}

function determinePartPriority(partStats) {
  if (partStats.studiedCards === 0) return 'Unstudied';
  if (
    partStats.accuracyPct < 65 ||
    partStats.avgWeaknessScore >= 55 ||
    (partStats.weakCardsCount > 0 && partStats.weakCardsCount >= Math.ceil(partStats.studiedCards * 0.5))
  ) {
    return 'Critical Focus';
  }
  if (partStats.accuracyPct < 82 || partStats.avgWeaknessScore >= 30 || partStats.weakCardsCount > 0) {
    return 'Needs Review';
  }
  if (partStats.accuracyPct >= 90 && partStats.weakCardsCount === 0 && partStats.masteredCards >= partStats.studiedCards * 0.7) {
    return 'Mastered';
  }
  return 'Improving';
}

function buildPartRecommendation(priority, partStats) {
  if (priority === 'Critical Focus') {
    return `Review ${partStats.part} first — ${partStats.totalWrong} misses and ${partStats.accuracyPct}% accuracy.`;
  }
  if (priority === 'Needs Review') {
    return `Practice ${partStats.weakCardsCount || 1} weak card(s) in ${partStats.part} to lift accuracy above 85%.`;
  }
  if (priority === 'Improving') {
    return `Keep spaced reviews on schedule for ${partStats.part}.`;
  }
  if (priority === 'Mastered') {
    return `Well mastered (${partStats.accuracyPct}% accuracy). Light periodic review only.`;
  }
  return `Start studying ${partStats.part} (${partStats.totalCards} new cards).`;
}

function computeAnalytics({ decks = [], memory = {}, deckFilter = '', now = new Date() }) {
  const cardMemoryMap = memory.cardMemoryMap || new Map();
  const reviewLog = Array.isArray(memory.reviewLog) ? memory.reviewLog : [];
  const sessions = Array.isArray(memory.sessions) ? memory.sessions : [];
  const reviewsByCard = buildReviewsByCard(reviewLog);

  const normalizedFilter = String(deckFilter || '').trim().toLowerCase();
  const filteredDecks = normalizedFilter && normalizedFilter !== 'all'
    ? decks.filter(
        (d) =>
          d.id.toLowerCase() === normalizedFilter ||
          d.name.toLowerCase() === normalizedFilter ||
          d.fileName.toLowerCase() === normalizedFilter
      )
    : decks;

  const activeDeckNames = new Set(filteredDecks.map((d) => d.name));
  const allCards = [];
  const partMap = new Map();

  let totalCards = 0;
  let studiedCards = 0;
  let masteredCards = 0;
  let dueToday = 0;
  let weakCardsCount = 0;
  let leechCount = 0;
  let regressingCount = 0;
  let totalAttempts = 0;
  let weightedCorrect = 0;

  for (const deck of filteredDecks) {
    for (const card of deck.cards) {
      totalCards += 1;
      const mem = cardMemoryMap.get(card.card_id) || {};
      const cardReviews = reviewsByCard.get(card.card_id) || [];
      const w = computeCardWeakness(mem, cardReviews, now);

      const attempts = Number(mem.total_attempts) || 0;
      const correct = Number(mem.correct_count) || 0;
      const hard = Number(mem.hard_count) || 0;
      const wrong = Number(mem.wrong_count) || 0;
      const streak = Number(mem.current_streak) || 0;
      const intervalDays = Number(mem.interval_days) || 0;
      const isMastered =
        attempts > 0 &&
        (mem.status === 'review') &&
        (intervalDays >= 6 || streak >= 3) &&
        !w.needsFocus;
      const isDue = attempts > 0 && isCardDue(mem, now);

      if (attempts > 0) {
        studiedCards += 1;
        totalAttempts += attempts;
        weightedCorrect += correct + 0.5 * hard;
      }
      if (isMastered) masteredCards += 1;
      if (isDue) dueToday += 1;
      if (eligibleForFocus(w, mem)) weakCardsCount += 1;
      if (w.isLeech) leechCount += 1;
      if (w.isRegressing) regressingCount += 1;

      const enriched = {
        card_id: card.card_id,
        deck: deck.name,
        deckId: deck.id,
        part: card.part,
        question: card.question,
        answer: card.answer,
        status: mem.status || 'new',
        total_attempts: attempts,
        correct_count: correct,
        hard_count: hard,
        wrong_count: wrong,
        accuracy_pct: w.accuracyPct,
        current_streak: streak,
        lapses: Number(mem.lapses) || 0,
        ease_factor: Number(mem.ease_factor) || 2.5,
        interval_days: intervalDays,
        last_rating: mem.last_rating || '',
        last_reviewed: mem.last_reviewed || '',
        next_due: mem.next_due || '',
        weaknessScore: w.weaknessScore,
        isLeech: w.isLeech,
        isRegressing: w.isRegressing,
        needsFocus: w.needsFocus,
        recentRatings: w.recentRatings,
        reason: w.reason,
        isDue,
        isMastered,
      };
      allCards.push(enriched);

      const partKey = `${deck.name}:::${card.part}`;
      if (!partMap.has(partKey)) {
        partMap.set(partKey, {
          deck: deck.name,
          deckId: deck.id,
          part: card.part,
          totalCards: 0,
          studiedCards: 0,
          masteredCards: 0,
          weakCardsCount: 0,
          totalWrong: 0,
          totalHard: 0,
          totalCorrect: 0,
          totalAttempts: 0,
          weaknessSum: 0,
        });
      }
      const p = partMap.get(partKey);
      p.totalCards += 1;
      if (attempts > 0) {
        p.studiedCards += 1;
        p.totalAttempts += attempts;
        p.totalWrong += wrong;
        p.totalHard += hard;
        p.totalCorrect += correct;
        p.weaknessSum += w.weaknessScore;
      }
      if (isMastered) p.masteredCards += 1;
      if (w.needsFocus) p.weakCardsCount += 1;
    }
  }

  const priorityRank = {
    'Critical Focus': 0,
    'Needs Review': 1,
    Improving: 2,
    Unstudied: 3,
    Mastered: 4,
  };

  const partsRanking = [...partMap.values()]
    .map((p) => {
      const accuracyPct = p.totalAttempts > 0
        ? Math.round(((p.totalCorrect + 0.5 * p.totalHard) / p.totalAttempts) * 100)
        : 0;
      const avgWeaknessScore = p.studiedCards > 0 ? Math.round(p.weaknessSum / p.studiedCards) : 0;
      const base = {
        deck: p.deck,
        deckId: p.deckId,
        part: p.part,
        totalCards: p.totalCards,
        studiedCards: p.studiedCards,
        masteredCards: p.masteredCards,
        weakCardsCount: p.weakCardsCount,
        totalWrong: p.totalWrong,
        totalAttempts: p.totalAttempts,
        accuracyPct,
        avgWeaknessScore,
      };
      const priority = determinePartPriority(base);
      return {
        ...base,
        priority,
        recommendation: buildPartRecommendation(priority, base),
      };
    })
    .sort((a, b) => {
      const prDiff = priorityRank[a.priority] - priorityRank[b.priority];
      if (prDiff !== 0) return prDiff;
      if (b.avgWeaknessScore !== a.avgWeaknessScore) return b.avgWeaknessScore - a.avgWeaknessScore;
      return b.totalWrong - a.totalWrong;
    });

  const focusQuestions = allCards
    .filter((c) => eligibleForFocus(c, c))
    .sort((a, b) => {
      if (b.weaknessScore !== a.weaknessScore) return b.weaknessScore - a.weaknessScore;
      if (b.wrong_count !== a.wrong_count) return b.wrong_count - a.wrong_count;
      return a.accuracy_pct - b.accuracy_pct;
    })
    .slice(0, 25);

  const regressingQuestions = allCards
    .filter((c) => c.isRegressing)
    .sort((a, b) => b.weaknessScore - a.weaknessScore);

  const filteredSessions = normalizedFilter && normalizedFilter !== 'all'
    ? sessions.filter((s) => activeDeckNames.has(s.deck))
    : sessions;

  const sessionTrend = [...filteredSessions]
    .sort((a, b) => (Date.parse(a.date || '') || 0) - (Date.parse(b.date || '') || 0))
    .map((s) => ({
      sessionId: s.session_id,
      date: s.date,
      deck: s.deck,
      mode: s.mode,
      scorePct: Number(s.score_pct) || 0,
      totalCards: Number(s.total_cards) || 0,
      againCount: Number(s.again_count) || 0,
      hardCount: Number(s.hard_count) || 0,
      goodCount: Number(s.good_count) || 0,
      easyCount: Number(s.easy_count) || 0,
      weakestPart: s.weakest_part || '',
    }));

  const filteredReviews = normalizedFilter && normalizedFilter !== 'all'
    ? reviewLog.filter((r) => activeDeckNames.has(r.deck))
    : reviewLog;

  const overallAccuracyPct = totalAttempts > 0 ? Math.round((weightedCorrect / totalAttempts) * 100) : 0;
  const masteryPct = totalCards > 0 ? Math.round((masteredCards / totalCards) * 100) : 0;

  const focusSummary = [];
  const criticalParts = partsRanking.filter((p) => p.priority === 'Critical Focus' || p.priority === 'Needs Review');
  if (criticalParts.length > 0) {
    const topPart = criticalParts[0];
    focusSummary.push(
      `Top priority part: "${topPart.part}" (${topPart.deck}) — ${topPart.accuracyPct}% accuracy across ${topPart.totalAttempts} attempts with ${topPart.totalWrong} misses.`
    );
  }
  if (focusQuestions.length > 0) {
    const topQ = focusQuestions[0];
    const snippet = topQ.question.length > 70 ? `${topQ.question.slice(0, 67)}...` : topQ.question;
    focusSummary.push(
      `Weakest question (${topQ.weaknessScore}/100): "${snippet}" — ${topQ.reason}.`
    );
  }
  if (regressingQuestions.length > 0) {
    focusSummary.push(
      `${regressingQuestions.length} card(s) regressed after earlier mastery — review them before they fade further.`
    );
  }
  if (focusSummary.length === 0) {
    if (studiedCards === 0) {
      focusSummary.push('Start your first study or exam session to build memory and unlock targeted focus guidance.');
    } else {
      focusSummary.push('Great retention! No critical weak spots detected — keep clearing due reviews on schedule.');
    }
  }

  // Flattened rows for Excel Focus_Report sheet
  const focusReportRows = [];
  let rank = 1;
  for (const part of partsRanking.filter((p) => p.studiedCards > 0)) {
    focusReportRows.push({
      rank: rank++,
      report_type: 'Part',
      priority: part.priority,
      deck: part.deck,
      part: part.part,
      question: `[All cards in ${part.part}]`,
      weakness_score: part.avgWeaknessScore,
      accuracy_pct: part.accuracyPct,
      wrong_count: part.totalWrong,
      attempts: part.totalAttempts,
      recent_trend: `${part.weakCardsCount} weak / ${part.totalCards} cards`,
      recommendation: part.recommendation,
    });
  }
  for (const q of focusQuestions) {
    focusReportRows.push({
      rank: rank++,
      report_type: 'Question',
      priority: q.isLeech ? 'Leech' : q.isRegressing ? 'Regressing' : 'Needs Focus',
      deck: q.deck,
      part: q.part,
      question: q.question,
      weakness_score: q.weaknessScore,
      accuracy_pct: q.accuracy_pct,
      wrong_count: q.wrong_count,
      attempts: q.total_attempts,
      recent_trend: q.recentRatings.join(' -> '),
      recommendation: q.reason,
    });
  }

  return {
    kpis: {
      totalCards,
      studiedCards,
      masteredCards,
      masteryPct,
      totalReviews: filteredReviews.length,
      overallAccuracyPct,
      dueToday,
      weakCardsCount,
      leechCount,
      regressingCount,
      studyStreakDays: computeStudyStreakDays(reviewLog, sessions, now),
    },
    sessionTrend,
    activity: reviewActivity(filteredReviews, now),
    ratingTotals: Object.fromEntries(['again', 'hard', 'good', 'easy'].map((rating) =>
      [rating, filteredReviews.filter((review) => review.rating === rating).length])),
    partsRanking,
    focusQuestions,
    regressingQuestions,
    focusSummary,
    focusReportRows,
  };
}

function buildSessionAnalysis({ sessionRecord, sessionResults = [], decks = [], memory = {}, now = new Date() }) {
  const sessions = Array.isArray(memory.sessions) ? memory.sessions : [];
  const cardMemoryMap = memory.cardMemoryMap || new Map();
  const reviewsByCard = buildReviewsByCard(memory.reviewLog || []);

  const priorSameDeck = sessions.filter(
    (s) => s.deck === sessionRecord.deck && s.session_id !== sessionRecord.session_id
  );
  const historicalAvgPct = priorSameDeck.length > 0
    ? Math.round(
        priorSameDeck.reduce((acc, s) => acc + (Number(s.score_pct) || 0), 0) / priorSameDeck.length
      )
    : null;
  const deltaPct = historicalAvgPct !== null ? Math.round(sessionRecord.score_pct - historicalAvgPct) : null;

  const chronicMisses = [];
  const firstTimeMisses = [];
  const partMap = new Map();

  for (const item of sessionResults) {
    const partName = item.part || 'General';
    if (!partMap.has(partName)) {
      partMap.set(partName, { part: partName, total: 0, wrong: 0, hard: 0 });
    }
    const pm = partMap.get(partName);
    pm.total += 1;
    if (item.rating === 'again') pm.wrong += 1;
    if (item.rating === 'hard') pm.hard += 1;

    if (item.rating === 'again' || item.rating === 'hard') {
      const mem = cardMemoryMap.get(item.card_id) || {};
      const cardReviews = reviewsByCard.get(item.card_id) || [];
      const priorReviews = cardReviews.filter((r) => r.session_id !== sessionRecord.session_id);
      const priorWrongCount = priorReviews.filter((r) => r.rating === 'again').length;
      const w = computeCardWeakness(mem, cardReviews, now);

      const missInfo = {
        card_id: item.card_id,
        part: partName,
        question: item.question || mem.question || '',
        answer: mem.answer || '',
        rating: item.rating,
        priorWrongCount,
        totalWrong: Number(mem.wrong_count) || 0,
        weaknessScore: w.weaknessScore,
        recentRatings: w.recentRatings,
        reason: w.reason,
      };
      if (priorWrongCount > 0) {
        chronicMisses.push(missInfo);
      } else {
        firstTimeMisses.push(missInfo);
      }
    }
  }

  const sessionParts = [...partMap.values()]
    .map((p) => ({
      ...p,
      accuracyPct: p.total > 0 ? Math.round(((p.total - p.wrong - 0.5 * p.hard) / p.total) * 100) : 100,
    }))
    .sort((a, b) => a.accuracyPct - b.accuracyPct || b.wrong - a.wrong);

  const sessionWeakestPart = sessionParts.find((p) => p.wrong > 0 || p.hard > 0)?.part || sessionParts[0]?.part || '';

  const deckAnalytics = computeAnalytics({
    decks,
    memory,
    deckFilter: sessionRecord.deck === 'ALL' ? '' : sessionRecord.deck,
    now,
  });
  const overallWeakestPart = deckAnalytics.partsRanking.find(
    (p) => p.priority === 'Critical Focus' || p.priority === 'Needs Review'
  )?.part || '';

  return {
    session: sessionRecord,
    historicalAvgPct,
    deltaPct,
    priorSessionsCount: priorSameDeck.length,
    priorBestPct: priorSameDeck.filter((session) => session.mode === sessionRecord.mode)
      .reduce((best, session) => Math.max(best ?? 0, Number(session.score_pct) || 0), null),
    chronicMisses: chronicMisses.sort((a, b) => b.weaknessScore - a.weaknessScore),
    firstTimeMisses: firstTimeMisses.sort((a, b) => b.weaknessScore - a.weaknessScore),
    sessionParts,
    sessionWeakestPart,
    overallWeakestPart,
    focusSummary: deckAnalytics.focusSummary,
    topFocusCards: deckAnalytics.focusQuestions.slice(0, 10),
  };
}

function reviewActivity(reviews, now = new Date()) {
  const counts = new Map();
  for (const review of reviews) {
    const day = toDateKey(review.timestamp);
    if (day) counts.set(day, (counts.get(day) || 0) + 1);
  }
  return Array.from({ length: 28 }, (_, i) => {
    const date = toDateKey(new Date(now.getTime() - (27 - i) * 86400000));
    return { date, count: counts.get(date) || 0 };
  });
}

module.exports = {
  computeCardWeakness,
  eligibleForFocus,
  reviewActivity,
  computeStudyStreakDays,
  computeAnalytics,
  buildSessionAnalysis,
};
