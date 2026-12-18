(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function renderTrendSvg(trend = [], escapeHtml) {
    if (!trend || trend.length === 0) {
      return '<p class="muted">Complete at least one study or exam session to see your score trend.</p>';
    }
    const items = trend.slice(-14);
    const w = 520;
    const h = 210;
    const padL = 38;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const points = items.map((s, idx) => {
      const x = items.length === 1 ? padL + plotW / 2 : padL + (idx / (items.length - 1)) * plotW;
      const y = padT + plotH - (Math.max(0, Math.min(100, s.scorePct)) / 100) * plotH;
      return { x, y, s };
    });

    const gridLines = [0, 25, 50, 75, 100].map((val) => {
      const y = padT + plotH - (val / 100) * plotH;
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3 3" />
        <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-muted)">${val}%</text>
      `;
    });

    const polyPoints = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const areaPoints = `${padL},${padT + plotH} ${polyPoints} ${points[points.length - 1].x.toFixed(1)},${padT + plotH}`;

    const dots = points.map((p, i) => {
      const shortDate = (p.s.date || '').slice(5, 10);
      return `
        <circle tabindex="0" aria-label="${escapeHtml(p.s.deck)} · ${escapeHtml(shortDate)} · ${p.s.scorePct}% · ${p.s.totalCards} ratings" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="var(--primary)" stroke="var(--surface)" stroke-width="2">
          <title>${escapeHtml(p.s.deck)} (${shortDate}): ${p.s.scorePct}% (${p.s.totalCards} cards)</title>
        </circle>
        <text x="${p.x.toFixed(1)}" y="${h - 10}" text-anchor="middle" font-size="10" fill="var(--text-muted)">${i === 0 || i === points.length - 1 || points.length <= 7 ? escapeHtml(shortDate) : ''}</text>
      `;
    });

    return `
      <svg viewBox="0 0 ${w} ${h}" role="group" aria-label="Session score trend">
        ${gridLines.join('')}
        ${points.length > 1 ? `<polygon points="${areaPoints}" fill="var(--primary-soft)" />` : ''}
        ${points.length > 1 ? `<polyline class="trend-line" pathLength="1" fill="none" stroke="var(--primary)" stroke-width="2.5" points="${polyPoints}" />` : ''}
        ${dots.join('')}
      </svg>
      <p class="trend-tooltip muted small" id="trendTooltip" role="status">Hover or focus a point for session details.</p>
    `;
  }

  function priorityClass(priority) {
    if (priority === 'Critical Focus') return 'prio-critical';
    if (priority === 'Needs Review') return 'prio-review';
    if (priority === 'Improving') return 'prio-improving';
    if (priority === 'Mastered') return 'prio-mastered';
    return 'prio-unstudied';
  }

  function renderRatingChips(ratings = [], escapeHtml) {
    if (!ratings || ratings.length === 0) return '<span class="muted small">-</span>';
    return ratings
      .map((r) => {
        const letter = r === 'again' ? 'A' : r === 'hard' ? 'H' : r === 'good' ? 'G' : 'E';
        return `<span class="rating-chip rc-${escapeHtml(r)}" title="${escapeHtml(r)}">${letter}</span>`;
      })
      .join('');
  }

  function renderAnalyticsView(data, escapeHtml, motion) {
    const k = data.kpis;
    $('analyticsPracticeWeakBtn').disabled = !k.weakCardsCount;
    $('activityGrid').innerHTML = `<div class="activity-grid" role="list" aria-label="Daily ratings">${(data.activity || [])
      .map(({ date, count }) => `<div class="activity-cell" role="listitem" title="${date}: ${count} reviews" aria-label="${date}: ${count} reviews" data-level="${count === 0 ? 0 : count < 5 ? 1 : count < 15 ? 2 : 3}"></div>`)
      .join('')}</div>`;
    $('ratingDistribution').innerHTML = Object.entries(data.ratingTotals || {}).map(([rating, count]) =>
      `<div class="rating-stat"><span>${escapeHtml(rating[0].toUpperCase() + rating.slice(1))}</span>
        <progress value="${count}" max="${Math.max(1, k.totalReviews)}" aria-label="${escapeHtml(rating)}"></progress><strong>${count}</strong></div>`).join('');
    $('analyticsFocusBanner').innerHTML = `
      <h3>Actionable Focus Plan</h3>
      <ul>${(data.focusSummary || []).map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>
    `;

    $('analyticsKpiGrid').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Overall Accuracy</div><div class="goal-ring" style="--ring:${k.overallAccuracyPct}%"><strong>${k.overallAccuracyPct}%</strong></div><div class="kpi-sub">${k.totalReviews} total reviews</div></div>
      <div class="kpi-card"><div class="kpi-label">Mastered Cards</div><div class="kpi-value">${k.masteredCards} / ${k.totalCards}</div><div class="kpi-sub">${k.masteryPct}% mastery</div></div>
      <div class="kpi-card"><div class="kpi-label">Due Today</div><div class="kpi-value c-new">${k.dueToday}</div><div class="kpi-sub">Scheduled SM-2 reviews</div></div>
      <div class="kpi-card"><div class="kpi-label">Weak Cards</div><div class="kpi-value c-learn">${k.weakCardsCount}</div><div class="kpi-sub">${k.leechCount} leech(es)</div></div>
      <div class="kpi-card"><div class="kpi-label">Regressions</div><div class="kpi-value c-hard">${k.regressingCount}</div><div class="kpi-sub">Forgotten after mastery</div></div>
      <div class="kpi-card"><div class="kpi-label">Study Streak</div><div class="kpi-value">${k.studyStreakDays}d</div><div class="kpi-sub">Consecutive active days</div></div>
    `;

    $('trendChartContainer').innerHTML = renderTrendSvg(data.sessionTrend, escapeHtml);
    motion.count($('analyticsKpiGrid').querySelector('.goal-ring strong'), k.overallAccuracyPct, '%');
    $('trendChartContainer').querySelectorAll('circle').forEach((dot) => {
      const showScore = () => { $('trendTooltip').textContent = dot.getAttribute('aria-label'); };
      dot.addEventListener('focus', showScore);
      dot.addEventListener('mouseenter', showScore);
    });

    const parts = data.partsRanking || [];
    $('partsRankingContainer').innerHTML = parts.length === 0
      ? '<p class="muted">No parts found yet.</p>'
      : `
        <table class="data-table">
          <thead>
            <tr>
              <th>Part / Deck</th>
              <th>Priority</th>
              <th>Accuracy</th>
              <th>Misses</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${parts.map((p) => `
              <tr>
                <td>
                  <details class="topic-details">
                    <summary><strong>${escapeHtml(p.part)}</strong> <span class="muted small">${escapeHtml(p.deck)} · ${p.studiedCards}/${p.totalCards} studied</span></summary>
                    <p class="muted small">${escapeHtml(p.recommendation)}</p>
                  </details>
                </td>
                <td><span class="priority-badge ${priorityClass(p.priority)}">${escapeHtml(p.priority)}</span></td>
                <td>${p.studiedCards ? `${p.accuracyPct}%` : '-'}</td>
                <td>${p.totalWrong}</td>
                <td class="actions-col">
                  <button class="btn btn-secondary btn-sm" data-action="practice-part" data-deck="${escapeHtml(p.deckId)}" data-part="${escapeHtml(p.part)}">Practice</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;

    const focusQs = data.focusQuestions || [];
    $('focusQuestionsContainer').innerHTML = focusQs.length === 0
      ? '<p class="muted">No weak questions detected yet! Missed or hard cards across sessions will appear here automatically.</p>'
      : `
        <table class="data-table">
          <thead>
            <tr>
              <th>Deck / Part</th>
              <th>Question (click to peek answer)</th>
              <th>Trend</th>
              <th>Misses</th>
              <th>Weakness</th>
              <th>Why Flagged</th>
            </tr>
          </thead>
          <tbody>
            ${focusQs.map((q) => `
              <tr class="q-expand-row">
                <td>
                  <strong>${escapeHtml(q.part)}</strong>
                  <div class="muted small">${escapeHtml(q.deck)}</div>
                </td>
                <td dir="auto">
                  <details><summary>${escapeHtml(q.question)}</summary>
                    <div class="q-answer-drawer" dir="auto">${escapeHtml(q.answer)}</div>
                  </details>
                </td>
                <td>${renderRatingChips(q.recentRatings, escapeHtml)}</td>
                <td>${q.wrong_count} / ${q.total_attempts}</td>
                <td><progress value="${q.weaknessScore}" max="100" aria-label="Weakness"></progress><strong>${q.weaknessScore}</strong>/100</td>
                <td>
                  ${q.isLeech ? '<span class="priority-badge prio-critical">Leech</span> ' : ''}
                  ${q.isRegressing ? '<span class="priority-badge prio-review">Regressing</span> ' : ''}
                  <span class="small muted">${escapeHtml(q.reason)}</span>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
  }

  window.MyAnkiInsights = { render: renderAnalyticsView };
})();
