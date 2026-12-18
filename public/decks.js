(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function dropButton(deck, escapeHtml) {
    return `<button class="btn btn-warn btn-sm" data-action="drop" data-deck-id="${escapeHtml(deck.id)}"
      aria-label="Drop ${escapeHtml(deck.name)}">Drop</button>`;
  }

  function renderRemovedDecks(decks, escapeHtml) {
    $('removedDecks').hidden = decks.length === 0;
    $('removedDecksSummary').textContent = `Removed decks (${decks.length})`;
    $('removedDecksList').innerHTML = decks.map((deck) => `<li>
      <span dir="auto">${escapeHtml(deck.fileName)}</span>
      <button class="btn btn-secondary btn-sm" data-action="restore" data-deck-id="${escapeHtml(deck.id)}"
        aria-label="Restore ${escapeHtml(deck.name)}">Restore</button>
    </li>`).join('');
  }

  function renderDeckCards(decks, state, escapeHtml) {
    const cards = $('deckCards');
    cards.innerHTML = decks.map((deck) => {
      const id = escapeHtml(deck.id);
      const favorite = state.preferences.favorites.includes(deck.id);
      const expanded = state.expandedDecks.has(deck.id);
      const parts = deck.parts.map((part) => `<li>
        <span dir="auto">${escapeHtml(part.part)}</span>
        <button class="btn btn-secondary btn-sm" data-action="start-study" data-deck="${id}" data-part="${escapeHtml(part.part)}" data-mode="spaced">Study part</button>
        <button class="btn btn-ghost btn-sm" data-action="start-study" data-deck="${id}" data-part="${escapeHtml(part.part)}" data-mode="exam">Exam</button>
      </li>`).join('');
      return `<article class="deck-card card-panel">
        <div class="deck-card-heading">
          <div><h2 dir="auto">${escapeHtml(deck.name)}</h2><p class="muted small">${deck.totalCards} cards · ${deck.parts.length} parts</p></div>
          <button class="btn btn-ghost btn-sm" data-action="favorite" data-deck-id="${id}" aria-pressed="${favorite}" aria-label="Favorite ${escapeHtml(deck.name)}">${favorite ? '★' : '☆'}</button>
        </div>
        <div class="deck-card-stat"><span>${deck.dueCount} due · ${deck.newCount} new · ${deck.learningCount} learning</span><strong>${deck.masteryPct}% mastered</strong></div>
        <progress aria-label="Mastery" max="100" value="${deck.masteryPct}"></progress>
        <div class="header-actions">
          <button class="btn btn-primary" data-action="start-study" data-deck="${id}" data-mode="spaced" ${deck.studyCount ? '' : 'disabled'}>Study ${deck.studyCount || ''}</button>
          <button class="btn btn-secondary" data-action="start-study" data-deck="${id}" data-mode="exam">Exam</button>
          <button class="btn btn-secondary" data-action="start-study" data-deck="${id}" data-mode="weak" ${deck.weakCount ? '' : 'disabled'}>Weak (${deck.weakCount})</button>
          ${dropButton(deck, escapeHtml)}
        </div>
        ${deck.parts.length > 1 ? `<button class="btn btn-ghost btn-sm" data-action="toggle-expand" data-deck-id="${id}" aria-expanded="${expanded}" aria-controls="parts-${id}">Parts <span class="chevron" aria-hidden="true">▸</span></button>
          <ul class="deck-parts ${expanded ? '' : 'hidden'}" id="parts-${id}">${parts}</ul>` : ''}
      </article>`;
    }).join('');
  }

  function renderDeckHero(state, escapeHtml) {
    const { reviewsToday = 0, streak = 0, decks = [] } = state.decksData;
    const goal = state.settings.dailyGoal || 30;
    const resume = state.session && !state.session.finished;
    const next = [...decks].sort((a, b) => b.studyCount - a.studyCount)[0];
    const progress = Math.min(100, 100 * reviewsToday / goal);
    const studyCount = next?.studyCount || 0;
    $('deckHero').innerHTML = `<div class="goal-ring" style="--ring:${progress}%" aria-hidden="true"><strong>${reviewsToday}</strong></div>
      <div class="goal-copy"><h2>Today’s review goal</h2><p>${reviewsToday} of ${goal} reviews · ${streak}-day streak</p></div>
      <div class="hero-action">${resume ? `<button class="btn btn-primary" data-action="resume">Continue studying</button><small dir="auto">${escapeHtml(state.session.deck)}</small>` :
        studyCount ? `<button class="btn btn-primary" data-action="start-study" data-mode="spaced" data-deck="${escapeHtml(next.id)}">Study ${studyCount} cards</button><small dir="auto">${escapeHtml(next.name)} · about ${Math.max(1, Math.ceil(studyCount / 6))} min</small>` : decks.length ? '<p class="muted">You’re caught up for now.</p>' : ''}</div>`;
  }

  function renderDecksView(state, escapeHtml) {
    const allDecks = state.decksData.decks || [];
    const query = $('deckSearch').value.toLowerCase().trim();
    const decks = allDecks.filter((deck) => (!state.favoritesOnly || state.preferences.favorites.includes(deck.id)) &&
      (!query || [deck.name, ...deck.parts.map((part) => part.part)].some((name) => name.toLowerCase().includes(query))));
    const sort = $('deckSort').value;
    decks.sort((a, b) => (sort === 'due' ? b.studyCount - a.studyCount : sort === 'mastery' ? b.masteryPct - a.masteryPct : 0) ||
      a.name.localeCompare(b.name));
    renderDeckHero(state, escapeHtml);
    renderDeckCards(decks, state, escapeHtml);
    renderRemovedDecks(state.decksData.removedDecks || [], escapeHtml);
    $('view-decks').dataset.layout = state.preferences.deckLayout || 'table';
    const grid = state.preferences.deckLayout === 'cards';
    $('deckLayout').setAttribute('aria-pressed', grid);
    $('deckLayout').textContent = grid ? 'Table view' : 'Card view';
    $('focusAllWeakBtn').disabled = !allDecks.some((deck) => deck.weakCount);
    $('bookmarkedQueueBtn').disabled = !Object.values(state.preferences.cards).some((info) => info.bookmarked);
    const totalCards = decks.reduce((s, d) => s + d.totalCards, 0);
    const totalNew = decks.reduce((s, d) => s + d.newCount, 0);
    const totalLearning = decks.reduce((s, d) => s + d.learningCount, 0);
    const totalDue = decks.reduce((s, d) => s + d.dueCount, 0);
    const totalWeak = decks.reduce((s, d) => s + d.weakCount, 0);

    $('decksSummaryStrip').innerHTML = `
      <div class="summary-stat"><div class="label">Total Cards</div><div class="val">${totalCards}</div></div>
      <div class="summary-stat"><div class="label">New</div><div class="val c-new">${totalNew}</div></div>
      <div class="summary-stat"><div class="label">Learning / Missed</div><div class="val c-learn">${totalLearning}</div></div>
      <div class="summary-stat"><div class="label">Due Today</div><div class="val c-due">${totalDue}</div></div>
      <div class="summary-stat"><div class="label">Need Focus</div><div class="val c-hard">${totalWeak}</div></div>
    `;

    const tbody = $('decksTableBody');
    const empty = $('decksEmptyState');
    $('deckList').classList.toggle('no-decks', decks.length === 0);
    empty.querySelector('h3').textContent = allDecks.length ? 'No matching decks' : 'No Excel decks found';
    empty.querySelector('p').hidden = Boolean(allDecks.length);
    if (decks.length === 0) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    const rows = [];
    for (const d of decks) {
      const expanded = state.expandedDecks.has(d.id);
      const hasMultipleParts = d.parts && d.parts.length > 1;
      rows.push(`
        <tr class="deck-row">
          <td>
            <div class="deck-title-cell">
              ${hasMultipleParts
                ? `<button class="expand-btn" data-action="toggle-expand" data-deck-id="${escapeHtml(d.id)}" aria-label="Parts for ${escapeHtml(d.name)}" aria-expanded="${expanded}"><span class="chevron" aria-hidden="true">▸</span></button>`
                : `<span style="width:20px;display:inline-block;"></span>`}
              <div>
                <div class="deck-name" dir="auto">${escapeHtml(d.name)}
                   <button class="btn btn-ghost btn-sm" data-action="favorite" data-deck-id="${escapeHtml(d.id)}" aria-label="Favorite ${escapeHtml(d.name)}" aria-pressed="${state.preferences.favorites.includes(d.id)}">${state.preferences.favorites.includes(d.id) ? '★' : '☆'}</button>
                 </div>
                <div class="deck-meta">${escapeHtml(d.fileName)} &bull; ${d.totalCards} cards &bull; ${d.parts.length} part(s)</div>
              </div>
            </div>
          </td>
          <td class="num-col"><strong class="c-new">${d.newCount}</strong></td>
          <td class="num-col"><strong class="c-learn">${d.learningCount}</strong></td>
          <td class="num-col"><strong class="c-due">${d.dueCount}</strong></td>
          <td class="num-col">
            <span class="mini-bar"><span class="mini-bar-fill" style="width:${d.masteryPct}%"></span></span>
            <span>${d.masteryPct}%</span>
          </td>
          <td class="actions-col">
            <button class="btn btn-primary btn-sm" data-action="start-study" data-deck="${escapeHtml(d.id)}" data-mode="spaced" ${d.studyCount ? '' : 'disabled'}>Study ${d.studyCount || ''}</button>
            <button class="btn btn-secondary btn-sm" data-action="start-study" data-deck="${escapeHtml(d.id)}" data-mode="exam">Exam All</button>
            <button class="btn btn-warn btn-sm" data-action="start-study" data-deck="${escapeHtml(d.id)}" data-mode="weak" ${d.weakCount === 0 ? 'disabled' : ''}>Focus Weak (${d.weakCount})</button>
            ${dropButton(d, escapeHtml)}
          </td>
        </tr>
      `);

      if (expanded && hasMultipleParts) {
        for (const p of d.parts) {
          rows.push(`
            <tr class="part-row">
              <td>
                <strong>${escapeHtml(p.part)}</strong>
                <span class="muted small"> &mdash; ${p.totalCards} cards${p.accuracyPct ? ` (${p.accuracyPct}% acc)` : ''}</span>
              </td>
              <td class="num-col c-new">${p.newCount}</td>
              <td class="num-col c-learn">${p.learningCount}</td>
              <td class="num-col c-due">${p.dueCount}</td>
              <td class="num-col">${p.totalCards ? Math.round((p.masteredCount / p.totalCards) * 100) : 0}%</td>
              <td class="actions-col">
                <button class="btn btn-secondary btn-sm" data-action="start-study" data-deck="${escapeHtml(d.id)}" data-part="${escapeHtml(p.part)}" data-mode="spaced">Study Part</button>
                <button class="btn btn-ghost btn-sm" data-action="start-study" data-deck="${escapeHtml(d.id)}" data-part="${escapeHtml(p.part)}" data-mode="exam">Exam Part</button>
              </td>
            </tr>
          `);
        }
      }
    }

    tbody.innerHTML = rows.join('');
  }

  window.MyAnkiDecks = { render: renderDecksView };
})();
