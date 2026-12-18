(() => {
  'use strict';

  const THEMES = [
    { id: 'anki-light', name: 'Anki Light', swatch: 'linear-gradient(135deg, #ffffff 55%, #2563eb 100%)' },
    { id: 'anki-dark', name: 'Anki Dark', swatch: 'linear-gradient(135deg, #1f2633 55%, #4f83ff 100%)' },
    { id: 'sepia', name: 'Sepia Paper', swatch: 'linear-gradient(135deg, #f9f5eb 55%, #8b5a2b 100%)' },
    { id: 'midnight', name: 'Midnight OLED', swatch: 'linear-gradient(135deg, #070a11 55%, #3b82f6 100%)' },
    { id: 'forest', name: 'Forest Focus', swatch: 'linear-gradient(135deg, #172821 55%, #22c55e 100%)' },
  ];

  const state = {
    view: 'decks',
    settings: {
      theme: 'anki-light',
      fontFamily: 'sans',
      fontSize: 22,
      cardWidth: 'normal',
      shuffle: false,
      orderMode: 'standard',
      dailyNewLimit: 25,
      decksDir: '',
    },
    decksData: { decks: [], warnings: [], decksDir: '', memoryPath: '' },
    expandedDecks: new Set(),
    session: null,
    analytics: null,
    starting: false,
    studyBusy: false,
    preferences: window.MyAnkiLocal.read('preferences', { favorites: [], cards: {} }),
  };

  const $ = (id) => document.getElementById(id);
  const motion = window.MyAnkiMotion;
  const local = window.MyAnkiLocal;

  function persistSession() {
    const session = state.session;
    if (!session || session.finished) {
      local.write('session', null);
      return;
    }
    local.write('session', { ...session, completedUniqueIds: [...session.completedUniqueIds] });
  }

  function restoreSession() {
    const session = local.read('session', null);
    if (Array.isArray(session?.queue) && !session.finished) {
      state.session = { ...session, completedUniqueIds: new Set(session.completedUniqueIds), cardShownAt: Date.now() };
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showAlert(msg) {
    const el = $('globalAlert');
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    const message = document.createElement('span');
    const dismiss = document.createElement('button');
    message.textContent = msg;
    dismiss.className = 'btn btn-ghost btn-sm';
    dismiss.type = 'button';
    dismiss.textContent = 'Close';
    dismiss.onclick = () => showAlert('');
    el.replaceChildren(message, dismiss);
    el.classList.remove('hidden');
  }

  function setSaveStatus(status, text) {
    const el = $('saveIndicator');
    el.className = `save-indicator ${status || ''}`.trim();
    el.textContent = text;
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
    }
    return data;
  }

  function applySettingsToDom(settings) {
    const root = document.documentElement;
    root.dataset.motion = settings.motion || 'subtle';
    motion.sync();
    root.setAttribute('data-theme', settings.theme || 'anki-light');
    root.setAttribute('data-font', settings.fontFamily || 'sans');
    root.setAttribute('data-width', settings.cardWidth || 'normal');
    root.style.setProperty('--card-font-size', `${settings.fontSize || 22}px`);
  }

  function switchView(viewName) {
    const changed = state.view !== viewName;
    state.view = viewName;
    document.documentElement.dataset.view = viewName;
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const target = $(`view-${viewName}`);
    if (target) {
      target.classList.add('active');
      if (changed) motion.enter(target, 'view');
    }

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      const active = btn.dataset.view === viewName;
      btn.classList.toggle('active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    if (viewName === 'decks') {
      loadDecks();
    } else if (viewName === 'analytics') {
      loadAnalytics();
    } else if (viewName === 'settings') {
      renderSettingsView();
    } else if (viewName === 'study') {
      renderStudyState();
      if (changed && state.session && !state.session.finished) motion.enter($('flashcardBox'), 'section');
    }
    if (changed) window.scrollTo({ top: 0, behavior: 'instant' });
  }

  /* ---------------- DECKS VIEW ---------------- */
  let deckLoad = 0;
  async function loadDecks() {
    const request = ++deckLoad;
    $('decksStatus').textContent = 'Loading decks…';
    $('reloadDecksBtn').disabled = true;
    try {
      const data = await api('/api/decks');
      if (request !== deckLoad) return;
      state.decksData = data;
      if (data.warnings && data.warnings.length > 0) {
        showAlert(data.warnings.join(' | '));
      } else {
        showAlert('');
      }
      renderDecksView();
    } catch (err) {
      if (request === deckLoad && state.view === 'decks') showAlert(err.message);
    } finally {
      if (request === deckLoad) {
        $('decksStatus').textContent = '';
        $('reloadDecksBtn').disabled = false;
      }
    }
  }

  const renderDecksView = () => window.MyAnkiDecks.render(state, escapeHtml);

  let movingDeck = false;

  async function moveDeck(action, id, button) {
    if (movingDeck || state.starting || state.studyBusy) return;
    const dropping = action === 'drop';
    const decks = dropping ? state.decksData.decks : state.decksData.removedDecks;
    const deck = decks?.find((entry) => entry.id === id);
    if (!deck) return;

    const folder = state.decksData.decksDir;
    const session = state.session;
    const closesSession = dropping && session && !session.finished &&
      (session.deckId === id || session.queue.some((card) => card.deckId === id) ||
       session.lastReview?.card.deckId === id);
    if (closesSession && session.pendingReview) {
      showAlert('Retry the pending rating before dropping this deck.');
      return;
    }

    movingDeck = true;
    try {
      if (dropping) {
        const dialog = $('dropDeckDialog');
        $('dropDeckDescription').textContent = `Move “${deck.name}” to Removed decks? You can restore it from the Decks screen. Your saved reviews will be kept.${closesSession ? ' This will end your current study session.' : ''}`;
        dialog.returnValue = 'cancel';
        dialog.showModal();
        await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
        if (dialog.returnValue !== 'drop') return;
      }
      button.disabled = true;
      await api(`/api/decks/${action}`, {
        method: 'POST',
        body: JSON.stringify({ id, expectedFolder: folder }),
      });
      if (closesSession && state.session === session) {
        state.session = null;
        persistSession();
      }
      if (dropping) state.expandedDecks.delete(id);
      $('deckActionStatus').textContent = dropping
        ? `“${deck.name}” moved to Removed decks.`
        : `“${deck.name}” restored.`;
      await loadDecks();
      if (state.view === 'decks') {
        const focusTarget = $('removedDecks').hidden ? $('importExcelBtn') : $('removedDecksSummary');
        focusTarget.focus({ preventScroll: true });
      }
    } catch (error) {
      showAlert(error.message);
    } finally {
      button.disabled = false;
      movingDeck = false;
    }
  }

  /* ---------------- STUDY / EXAM VIEW ---------------- */
  async function startStudy({ deck = 'ALL', mode = 'spaced', part = '', order = '' }) {
    if (movingDeck || state.starting || state.studyBusy || state.session?.pendingReview) {
      if (state.session?.pendingReview) switchView('study');
      return;
    }
    if (state.session && !state.session.finished && state.session.results.length &&
      !window.confirm('Start a new session? Saved reviews will be kept and the current session will close.')) return;
    const sourceView = state.view;
    state.starting = true;
    setSaveStatus('saving', 'Preparing session…');
    try {
      const effectiveOrder = order || (state.settings.shuffle ? 'shuffle' : state.settings.orderMode || 'standard');
      const params = new URLSearchParams({ deck, mode, order: effectiveOrder });
      if (part) params.set('part', part);

      const data = await api(`/api/study-queue?${params.toString()}`);
      if (state.view !== sourceView) return;
      if (mode === 'bookmarks') data.cards = data.cards.filter((card) =>
        state.preferences.cards[card.card_id]?.bookmarked || state.preferences.cards[card.legacyId]?.bookmarked);
      if (!data.cards || data.cards.length === 0) {
        const reason = mode === 'bookmarks' ? 'No bookmarked cards were found in the current folder.' : mode === 'weak'
          ? 'No weak or missed cards are flagged yet for this selection.'
          : mode === 'spaced'
            ? 'All due and new cards in this deck are caught up! Try "Exam All" to review anyway.'
            : 'No cards found for this selection.';
        showAlert(reason);
        return;
      }

      showAlert('');
      const deckObj = (state.decksData.decks || []).find((d) => d.id === deck || d.name === deck);
      const deckTitle = deck === 'ALL'
        ? 'All Decks'
        : `${deckObj ? deckObj.name : deck}${part ? ` / ${part}` : ''}`;

      state.session = {
        sessionId: crypto.randomUUID(),
        deck: deck === 'ALL' ? 'ALL' : (deckObj ? deckObj.name : deck),
        deckId: deck,
        part,
        mode,
        order: effectiveOrder,
        queue: data.cards,
        initialTotal: data.cards.length,
        completedUniqueIds: new Set(),
        counts: { again: 0, hard: 0, good: 0, easy: 0 },
        results: [],
        startedAt: Date.now(),
        cardShownAt: Date.now(),
        revealed: false,
        finished: false,
        analysis: null,
      };

      persistSession();
      switchView('study');
    } catch (err) {
      showAlert(err.message);
    } finally {
      state.starting = false;
      setSaveStatus('', 'Ready');
    }
  }

  function renderStudyState() {
    const sess = state.session;
    const idleEl = $('studyIdleState');
    const activeEl = $('studyActiveContainer');
    const completeEl = $('studyCompleteContainer');

    if (!sess) {
      idleEl.classList.remove('hidden');
      activeEl.classList.add('hidden');
      completeEl.classList.add('hidden');
      return;
    }

    idleEl.classList.add('hidden');

    if (sess.finished) {
      activeEl.classList.add('hidden');
      completeEl.classList.remove('hidden');
      renderSessionComplete(sess.analysis);
      return;
    }

    completeEl.classList.add('hidden');
    activeEl.classList.remove('hidden');

    const card = sess.queue[0];
    if (!card) {
      activeEl.classList.add('hidden');
      completeEl.classList.remove('hidden');
      completeEl.innerHTML = `<div class="card-panel empty-state">
        <h2>All cards reviewed</h2><p class="muted">${sess.results.length} ratings in this session</p>
        <div class="end-actions">
          <button class="btn btn-primary" id="finishReviewed">See results</button>
          ${sess.lastReview ? '<button class="btn btn-secondary" id="undoReviewed">Undo last rating</button>' : ''}
        </div>
      </div>`;
      $('finishReviewed').onclick = (event) => {
        event.currentTarget.disabled = true;
        finishStudySession();
      };
      if ($('undoReviewed')) $('undoReviewed').onclick = undoRating;
      return;
    }

    const doneCount = sess.completedUniqueIds.size;
    const totalCount = sess.initialTotal;
    const pct = totalCount > 0 ? Math.min(100, Math.round((doneCount / totalCount) * 100)) : 0;

    $('studyModeBadge').textContent = ({ exam: 'Exam', weak: 'Weak Focus', bookmarks: 'Bookmarks' })[sess.mode] || 'Spaced';
    $('studyDeckTitle').textContent = sess.deck + (sess.part ? ` — ${sess.part}` : '');
    $('studyProgressText').textContent = `${doneCount} / ${totalCount} (${sess.queue.length} left)`;
    $('studyProgressBar').style.transform = `scaleX(${pct / 100})`;
    $('studyProgressBar').parentElement.setAttribute('aria-valuenow', pct);
    $('flashcardBox').classList.toggle('revealed', sess.revealed);

    const isShuffled = sess.order === 'shuffle';
    $('studyShuffleToggleBtn').textContent = `Shuffle: ${isShuffled ? 'On' : 'Off'}`;

    $('cardPartPill').textContent = `${card.deck} • ${card.part}`;

    const attempts = Number(card.mem?.total_attempts) || 0;
    const pills = [];
    if (attempts === 0) {
      pills.push('<span class="stat-chip">New Card</span>');
    } else {
      pills.push(`<span class="stat-chip">Acc: ${card.mem.accuracy_pct}%</span>`);
      pills.push(`<span class="stat-chip">Streak: ${card.mem.current_streak}</span>`);
      if (card.mem.wrong_count > 0) {
        pills.push(`<span class="stat-chip warn">Misses: ${card.mem.wrong_count}</span>`);
      }
      if (card.weakness?.isLeech) {
        pills.push('<span class="stat-chip warn">Leech</span>');
      }
    }
    $('cardStatsPills').innerHTML = pills.join('');

    $('cardQuestionText').textContent = card.question;
    $('cardAnswerText').textContent = card.answer;
    renderStudyControls(sess, card);

    if (sess.revealed) {
      $('cardDivider').classList.remove('hidden');
      $('cardAnswerBox').classList.remove('hidden');
      $('showAnswerWrap').classList.add('hidden');
      $('ratingButtonsWrap').classList.remove('hidden');

      const p = card.previewIntervals || {};
      $('intervalAgain').textContent = p.again ? p.again.label : '10m';
      $('intervalHard').textContent = p.hard ? p.hard.label : '12h';
      $('intervalGood').textContent = p.good ? p.good.label : '1d';
      $('intervalEasy').textContent = p.easy ? p.easy.label : '4d';
    } else {
      $('cardDivider').classList.add('hidden');
      $('cardAnswerBox').classList.add('hidden');
      $('showAnswerWrap').classList.remove('hidden');
      $('ratingButtonsWrap').classList.add('hidden');
    }
  }

  function saveCardPreference(card, patch) {
    const current = state.preferences.cards[card.card_id] || state.preferences.cards[card.legacyId];
    if (card.legacyId) delete state.preferences.cards[card.legacyId];
    state.preferences.cards[card.card_id] = { ...current, ...patch };
    if (!local.write('preferences', state.preferences)) showAlert('Your browser could not save this preference.');
  }

  function updateTimer() {
    const sess = state.session;
    const enabled = Boolean(state.settings.showTimer && sess && !sess.finished);
    $('studyTimer').classList.toggle('hidden', !enabled);
    if (!enabled || state.view !== 'study') return;
    const elapsed = Math.max(0, Math.floor((Date.now() - sess.startedAt) / 1000));
    $('studyTimer').textContent = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
  }

  function renderStudyControls(sess, card) {
    const pending = sess.pendingReview;
    document.querySelectorAll('.rate-btn').forEach((button) => {
      button.disabled = state.studyBusy || Boolean(pending && button.dataset.rating !== pending.rating);
      button.classList.toggle('selected-rating', pending?.rating === button.dataset.rating);
    });
    $('reviewStatus').textContent = state.studyBusy ? 'Working…' : pending ? 'Select the highlighted rating to retry.' : '';
    $('finishSessionEarlyBtn').disabled = state.studyBusy || Boolean(pending);
    $('undoRatingBtn').disabled = state.studyBusy || Boolean(pending) || !sess.lastReview;
    $('studyShuffleToggleBtn').disabled = state.studyBusy || Boolean(pending) || sess.queue.length < 2;
    const data = state.preferences.cards[card.card_id] || state.preferences.cards[card.legacyId] || {};
    $('bookmarkBtn').setAttribute('aria-pressed', Boolean(data.bookmarked));
    $('bookmarkBtn').textContent = data.bookmarked ? 'Bookmarked' : 'Bookmark';
    if ($('cardNote').dataset.card !== card.card_id) {
      $('cardNote').dataset.card = card.card_id;
      $('cardNote').open = false;
      $('cardNoteInput').value = data.note || '';
    }
    updateTimer();
  }

  function revealCurrentCard() {
    const sess = state.session;
    if (!sess || sess.finished || sess.revealed || state.studyBusy || !sess.queue.length) return;
    sess.revealed = true;
    persistSession();
    renderStudyState();
    const card = sess.queue[0];
    const short = Math.max(card.question.length, card.answer.length) < 100 && !/[\n\r]/.test(card.question + card.answer);
    motion.enter($('cardAnswerBox'), short && state.settings.flipShortCards ? 'flip' : 'reveal');
    motion.enter($('ratingButtonsWrap'), 'section');
    $('cardAnswerBox').focus({ preventScroll: true });
  }

  function saveFeedback(result) {
    if (result?.locked) {
      setSaveStatus('pending', 'Saved locally');
      showAlert(result.warning || 'Reviews are saved locally. Close Excel to update the main workbook.');
    } else {
      setSaveStatus('', result?.queued ? 'Saved locally' : 'Saved');
      showAlert('');
    }
  }

  function isMastered(card, weakness) {
    return card?.status === 'review' && !weakness?.needsFocus &&
      (card.interval_days >= 6 || card.current_streak >= 3);
  }

  async function rateCurrentCard(rating) {
    const sess = state.session;
    if (!sess || sess.finished || !sess.revealed || !sess.queue.length || state.studyBusy) return;
    if (sess.pendingReview && rating !== sess.pendingReview.rating) return;

    const card = sess.queue[0];
    const pending = sess.pendingReview || {
      rating,
      id: crypto.randomUUID(),
      elapsedSec: Math.max(1, Math.round((Date.now() - sess.cardShownAt) / 1000)),
    };
    state.studyBusy = true;
    sess.pendingReview = pending;
    persistSession();
    renderStudyControls(sess, card);
    motion.enter(document.querySelector(`[data-rating="${rating}"]`), 'press');
    setSaveStatus('saving', 'Saving…');

    try {
      const response = await api('/api/review', {
        method: 'POST',
        body: JSON.stringify({
          card_id: card.card_id, deck: card.deck, part: card.part,
          question: card.question, answer: card.answer, rating, mode: sess.mode,
          session_id: sess.sessionId, response_time_sec: pending.elapsedSec, attempt_id: pending.id,
        }),
      });

      sess.queue.shift();
      const requeued = sess.mode === 'spaced' && response.requeueInSession;
      if (requeued) {
        sess.queue.splice(Math.min(sess.queue.length, 3), 0, {
          ...card, mem: response.card, weakness: response.weakness, previewIntervals: response.previewIntervals,
        });
      }
      sess.lastReview = { id: pending.id, card, rating, requeued, alreadyCounted: sess.completedUniqueIds.has(card.card_id) };
      const wasMastered = isMastered(card.mem, card.weakness);
      const mastered = !wasMastered && isMastered(response.card, response.weakness);
      sess.results.push({ card_id: card.card_id, part: card.part, question: card.question, rating,
        mastered, nextDue: response.card?.next_due });
      sess.counts[rating] += 1;
      sess.completedUniqueIds.add(card.card_id);
      sess.pendingReview = null;
      sess.revealed = false;
      sess.cardShownAt = Date.now();
      saveFeedback(response.saveResult);
      persistSession();
    } catch (err) {
      setSaveStatus('error', 'Review needs retry');
      showAlert(err.message);
    } finally {
      state.studyBusy = false;
      if (state.session === sess && state.view === 'study' && sess.queue.length) {
        renderStudyState();
        if (!sess.pendingReview) {
          motion.enter($('flashcard-body'), 'next');
          $('showAnswerBtn').focus({ preventScroll: true });
          $('flashcardBox').scrollIntoView({ block: 'nearest', behavior: 'instant' });
        }
      }
    }
    if (state.view === 'study' && !sess.queue.length && !sess.pendingReview) {
      renderStudyState();
      $('finishReviewed')?.focus();
    }
  }

  async function undoRating() {
    const sess = state.session;
    const review = sess?.lastReview;
    if (!review || sess.finished || sess.pendingReview || state.studyBusy) return;

    state.studyBusy = true;
    if (sess.queue[0]) renderStudyControls(sess, sess.queue[0]);
    setSaveStatus('saving', 'Undoing rating…');
    try {
      const response = await api('/api/review/undo', {
        method: 'POST',
        body: JSON.stringify({ attempt_id: review.id, session_id: sess.sessionId }),
      });
      if (review.requeued) sess.queue = sess.queue.filter((card) => card.card_id !== review.card.card_id);
      sess.queue.unshift(review.card);
      sess.results.pop();
      sess.counts[review.rating] -= 1;
      if (!review.alreadyCounted) sess.completedUniqueIds.delete(review.card.card_id);
      sess.lastReview = null;
      sess.revealed = true;
      sess.cardShownAt = Date.now();
      persistSession();
      saveFeedback(response.saveResult);
    } catch (err) {
      showAlert(err.message);
      setSaveStatus('error', 'Undo failed');
    } finally {
      state.studyBusy = false;
      if (state.view === 'study') {
        renderStudyState();
        if (sess.revealed) $('cardAnswerBox').focus({ preventScroll: true });
      }
    }
  }

  async function finishStudySession() {
    const sess = state.session;
    if (!sess || sess.finished || state.studyBusy || sess.pendingReview) return;

    const totalReviewed = sess.results.length;
    if (totalReviewed === 0) {
      state.session = null;
      persistSession();
      switchView('decks');
      return;
    }

    const durationSec = Math.max(1, Math.round((Date.now() - sess.startedAt) / 1000));
    state.studyBusy = true;
    if (sess.queue[0]) renderStudyControls(sess, sess.queue[0]);
    setSaveStatus('saving', 'Analyzing…');
    try {
      const resp = await api('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({
          session_id: sess.sessionId,
          deck: sess.deck,
          mode: sess.mode,
          total_cards: totalReviewed,
          again_count: sess.counts.again,
          hard_count: sess.counts.hard,
          good_count: sess.counts.good,
          easy_count: sess.counts.easy,
          duration_sec: durationSec,
          results: sess.results,
        }),
      });
      sess.analysis = resp.analysis;
      sess.finished = true;
      persistSession();
      saveFeedback(resp.saveResult);
      if (state.view === 'study') {
        renderStudyState();
        motion.enter($('studyCompleteContainer'), 'complete');
        motion.count($('studyCompleteContainer').querySelector('.completion-ring strong'), resp.analysis.session.score_pct, '%');
        $('studyCompleteContainer').querySelector('h1')?.focus();
      }
    } catch (err) {
      setSaveStatus('error', 'Save Error');
      showAlert(err.message);
      if (!sess.queue.length) {
        $('studyActiveContainer').classList.add('hidden');
        $('studyCompleteContainer').classList.remove('hidden');
        $('studyCompleteContainer').innerHTML = '<div class="card-panel empty-state"><p>Your reviews are saved. Retry the session summary.</p><button class="btn btn-primary" id="retryFinish">Retry summary</button></div>';
        $('retryFinish').onclick = finishStudySession;
      }
    } finally {
      state.studyBusy = false;
      if (sess.queue[0] && !sess.finished && state.view === 'study') renderStudyControls(sess, sess.queue[0]);
    }
  }

  function toggleSessionShuffle() {
    const sess = state.session;
    if (!sess || sess.finished || state.studyBusy || sess.pendingReview || sess.queue.length <= 1) return;
    if (sess.order === 'shuffle') {
      sess.order = 'standard';
    } else {
      sess.order = 'shuffle';
      const current = sess.queue[0];
      const rest = sess.queue.slice(1);
      for (let i = rest.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      sess.queue = [current, ...rest];
    }
    persistSession();
    renderStudyState();
  }

  function renderSessionComplete(analysis) {
    const container = $('studyCompleteContainer');
    if (!analysis) {
      container.innerHTML = '<div class="card-panel empty-state"><h2>Session Complete</h2></div>';
      return;
    }
    const s = analysis.session;
    const deltaText = analysis.deltaPct === null
      ? 'First recorded session for this deck'
      : analysis.deltaPct >= 0
        ? `+${analysis.deltaPct}% vs your ${analysis.historicalAvgPct}% average`
        : `${analysis.deltaPct}% vs your ${analysis.historicalAvgPct}% average`;

    const results = state.session.results;
    const latest = new Map(results.map((item) => [item.card_id, item]));
    const nextDue = [...latest.values()].map((item) => item.nextDue).filter(Boolean).sort()[0];
    const newlyMastered = [...latest.values()].filter((item) => item.mastered).length;
    const record = analysis.priorBestPct !== null && s.score_pct > analysis.priorBestPct;
    const focusBullets = (analysis.focusSummary || [])
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join('');

    const chronicHtml = (analysis.chronicMisses || []).length > 0
      ? analysis.chronicMisses
          .map(
            (m) => `
          <tr>
            <td><strong>${escapeHtml(m.part)}</strong></td>
            <td dir="auto">${escapeHtml(m.question)}</td>
            <td><span class="priority-badge prio-critical">Missed ${m.totalWrong}x total</span></td>
            <td>${m.weaknessScore}/100</td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="4" class="muted">No chronic repeat misses in this session.</td></tr>';

    const firstTimeHtml = (analysis.firstTimeMisses || []).length > 0
      ? analysis.firstTimeMisses
          .map(
            (m) => `
          <tr>
            <td><strong>${escapeHtml(m.part)}</strong></td>
            <td dir="auto">${escapeHtml(m.question)}</td>
            <td><span class="priority-badge prio-review">${escapeHtml(m.rating)}</span></td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="3" class="muted">No new misses in this session.</td></tr>';

    container.innerHTML = `
      <div class="card-panel">
        <div class="view-header">
          <div>
            <h1 tabindex="-1">Session complete</h1>
            <p class="muted" dir="auto">${escapeHtml(s.deck)}</p>
            <p class="muted">${escapeHtml(deltaText)} &bull; Duration: ${s.duration_sec}s</p>
          </div>
          <div class="header-actions">
            <button class="btn btn-secondary" id="completeBackDecksBtn">Back to Decks</button>
            <button class="btn btn-secondary" id="completeOpenAnalyticsBtn">Full Analytics</button>
            <button class="btn btn-primary" id="completeDrillWeakBtn" ${analysis.topFocusCards?.length ? '' : 'disabled'}>Drill Weak Cards Now</button>
          </div>
        </div>

        <div class="completion-metrics ${record ? 'personal-best' : ''}">
          <div class="goal-ring completion-ring" style="--ring:${s.score_pct}%"><strong>${s.score_pct}%</strong></div>
          <div><p><span class="completion-check" aria-hidden="true">✓</span> <strong>${record ? 'New personal best' : 'Session score'}</strong></p>
          <p class="muted">${latest.size} unique ${latest.size === 1 ? 'card' : 'cards'} · ${s.total_cards} ${s.total_cards === 1 ? 'rating' : 'ratings'} · ${newlyMastered} newly mastered</p>
          ${nextDue ? `<p class="muted small">Earliest next review ${escapeHtml(new Date(nextDue).toLocaleString())}</p>` : ''}</div>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card"><div class="kpi-label">Again (Wrong)</div><div class="kpi-value c-learn">${s.again_count}</div></div>
          <div class="kpi-card"><div class="kpi-label">Hard</div><div class="kpi-value c-hard">${s.hard_count}</div></div>
          <div class="kpi-card"><div class="kpi-label">Good</div><div class="kpi-value c-due">${s.good_count}</div></div>
          <div class="kpi-card"><div class="kpi-label">Easy</div><div class="kpi-value c-new">${s.easy_count}</div></div>
          <div class="kpi-card"><div class="kpi-label">Weakest Part Today</div><div class="kpi-value" style="font-size:1.1rem">${escapeHtml(analysis.sessionWeakestPart || 'None')}</div></div>
        </div>

        <div class="focus-banner">
          <h3>Where to Focus Next (Based on All Past Sessions)</h3>
          <ul>${focusBullets}</ul>
        </div>

        <div class="analytics-two-col">
          <div>
            <h3>Repeated Misses (Remembered from Past Sessions)</h3>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>Part</th><th>Question</th><th>History</th><th>Weakness</th></tr></thead>
                <tbody>${chronicHtml}</tbody>
              </table>
            </div>
          </div>
          <div>
            <h3>First-Time / Hard Cards This Session</h3>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>Part</th><th>Question</th><th>Rating</th></tr></thead>
                <tbody>${firstTimeHtml}</tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    $('completeBackDecksBtn').addEventListener('click', () => {
      state.session = null;
      switchView('decks');
    });
    $('completeOpenAnalyticsBtn').addEventListener('click', () => {
      state.session = null;
      switchView('analytics');
    });
    $('completeDrillWeakBtn').addEventListener('click', () => {
      const targetDeck = state.session?.deckId || 'ALL';
      startStudy({ deck: targetDeck, mode: 'weak', order: 'weakest-first' });
    });
  }

  /* ---------------- ANALYTICS VIEW ---------------- */
  let analyticsLoad = 0;
  async function loadAnalytics(deckFilterOverride) {
    const request = ++analyticsLoad;
    $('analyticsStatus').textContent = 'Updating insights…';
    $('analyticsPracticeWeakBtn').disabled = true;
    try {
      const select = $('analyticsDeckFilter');
      const deckFilter = deckFilterOverride !== undefined ? deckFilterOverride : (select.value || '');
      const params = deckFilter ? `?deck=${encodeURIComponent(deckFilter)}` : '';
      const data = await api(`/api/analytics${params}`);
      if (request !== analyticsLoad || state.view !== 'analytics') return;
      state.analytics = data;

      const currentVal = deckFilter;
      const options = ['<option value="">All Decks</option>'];
      for (const d of data.availableDecks || []) {
        options.push(`<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`);
      }
      select.innerHTML = options.join('');
      select.value = currentVal;

      window.MyAnkiInsights.render(data, escapeHtml, motion);
    } catch (err) {
      if (request === analyticsLoad && state.view === 'analytics') showAlert(err.message);
    } finally {
      if (request === analyticsLoad) $('analyticsStatus').textContent = '';
    }
  }

  /* ---------------- SETTINGS VIEW ---------------- */
  async function loadSettings() {
    const data = await api('/api/settings');
    state.settings = data.settings;
    applySettingsToDom(state.settings);
    $('resolvedDecksDirText').textContent = `Active folder: ${data.resolvedDecksDir}`;
    $('memoryPathText').textContent = data.memoryPath;
  }

  function renderSettingsView() {
    const s = state.settings;
    $('themeSwatchGrid').innerHTML = THEMES.map((t) => `
      <button class="swatch-btn ${s.theme === t.id ? 'active' : ''}" data-theme-id="${t.id}">
        <div class="swatch-preview" style="background:${t.swatch}"></div>
        <div>${escapeHtml(t.name)}</div>
      </button>
    `).join('');

    $('fontFamilySelect').value = s.fontFamily;
    $('fontSizeSlider').value = s.fontSize;
    $('fontSizeValue').textContent = `${s.fontSize}px`;
    $('cardWidthSelect').value = s.cardWidth;
    $('orderModeSelect').value = s.orderMode;
    $('motionSelect').value = s.motion;
    $('dailyGoalInput').value = s.dailyGoal;
    $('flipCheckbox').checked = s.flipShortCards;
    $('timerCheckbox').checked = s.showTimer;
    $('shuffleCheckbox').checked = Boolean(s.shuffle);
    $('dailyNewLimitInput').value = s.dailyNewLimit;
    $('decksDirInput').value = s.decksDir || '';
  }

  let settingsWrite = Promise.resolve();
  function updateSettings(patch) {
    settingsWrite = settingsWrite.then(() => saveSettingsPatch(patch));
    return settingsWrite;
  }

  async function saveSettingsPatch(patch) {
    setSaveStatus('saving', 'Saving...');
    try {
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      state.settings = data.settings;
      applySettingsToDom(state.settings);
      $('resolvedDecksDirText').textContent = `Active folder: ${data.resolvedDecksDir}`;
      $('memoryPathText').textContent = data.memoryPath;
      if (state.view === 'settings') {
        const focusedTheme = document.activeElement?.dataset.themeId;
        renderSettingsView();
        if (focusedTheme) $('themeSwatchGrid').querySelector(`[data-theme-id="${focusedTheme}"]`)?.focus();
      }
      setSaveStatus('', 'Saved');
      showAlert('');
    } catch (err) {
      setSaveStatus('error', 'Error');
      showAlert(err.message);
    }
  }

  /* ---------------- EVENTS & INIT ---------------- */
  function bindEvents() {
    $('brandHomeBtn').addEventListener('click', () => switchView('decks'));
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('reloadDecksBtn').addEventListener('click', loadDecks);
    $('bookmarkedQueueBtn').addEventListener('click', () => startStudy({ mode: 'bookmarks' }));
    $('focusAllWeakBtn').addEventListener('click', () => {
      startStudy({ deck: 'ALL', mode: 'weak', order: 'weakest-first' });
    });

    $('importExcelBtn').addEventListener('click', () => $('importExcelInput').click());
    $('importExcelInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const result = String(reader.result || '');
          const base64Data = result.includes(',') ? result.split(',')[1] : result;
          setSaveStatus('saving', 'Importing...');
          const upload = (collision) => api('/api/decks/import', {
            method: 'POST',
            body: JSON.stringify({ fileName: file.name, base64Data, collision }),
          });
          try {
            await upload();
          } catch (err) {
            if (err.status !== 409) throw err;
            const dialog = $('importChoice');
            dialog.returnValue = 'cancel';
            dialog.showModal();
            await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
            if (dialog.returnValue === 'cancel') {
              setSaveStatus('', 'Ready');
              return;
            }
            await upload(dialog.returnValue);
          }
          setSaveStatus('', 'Imported');
          await loadDecks();
        } catch (err) {
          setSaveStatus('error', 'Import Error');
          showAlert(err.message);
        }
      };
      reader.onerror = () => showAlert('Could not read the selected file.');
      reader.readAsDataURL(file);
    });

    $('deckSearch').addEventListener('input', renderDecksView);
    $('deckSort').addEventListener('change', renderDecksView);
    $('favoritesFilter').addEventListener('click', () => {
      state.favoritesOnly = !state.favoritesOnly;
      $('favoritesFilter').setAttribute('aria-pressed', state.favoritesOnly);
      renderDecksView();
    });
    $('deckLayout').addEventListener('click', () => {
      state.preferences.deckLayout = state.preferences.deckLayout === 'cards' ? 'table' : 'cards';
      local.write('preferences', state.preferences);
      renderDecksView();
    });

    function handleDeckAction(e) {
      const btn = e.target.closest('button[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'drop' || action === 'restore') {
        moveDeck(action, btn.dataset.deckId, btn);
      } else if (action === 'resume' && !movingDeck) {
        switchView('study');
      } else if (action === 'favorite') {
        const id = btn.dataset.deckId;
        const favorites = state.preferences.favorites;
        state.preferences.favorites = favorites.includes(id) ? favorites.filter((item) => item !== id) : [...favorites, id];
        local.write('preferences', state.preferences);
        renderDecksView();
        e.currentTarget.querySelector(`[data-action="favorite"][data-deck-id="${id}"]`)?.focus();
      } else if (action === 'toggle-expand') {
        const id = btn.dataset.deckId;
        if (state.expandedDecks.has(id)) state.expandedDecks.delete(id);
        else state.expandedDecks.add(id);
        renderDecksView();
        e.currentTarget.querySelector(`[data-action="toggle-expand"][data-deck-id="${id}"]`)?.focus();
        if (state.expandedDecks.has(id)) {
          motion.enter($(`parts-${id}`), 'reveal');
          let row = e.currentTarget.querySelector(`[data-action="toggle-expand"][data-deck-id="${id}"]`)?.closest('tr')?.nextElementSibling;
          while (row?.classList.contains('part-row')) {
            motion.enter(row, 'reveal');
            row = row.nextElementSibling;
          }
        }
      } else if (action === 'start-study') {
        startStudy({
          deck: btn.dataset.deck,
          mode: btn.dataset.mode,
          part: btn.dataset.part || '',
        });
      }
    }
    ['decksTableBody', 'deckCards', 'deckHero', 'removedDecksList'].forEach((id) => $(id).addEventListener('click', handleDeckAction));

    $('backToDecksIdleBtn').addEventListener('click', () => switchView('decks'));
    $('exitStudyBtn').addEventListener('click', () => switchView('decks'));
    $('finishSessionEarlyBtn').addEventListener('click', finishStudySession);
    $('studyShuffleToggleBtn').addEventListener('click', toggleSessionShuffle);
    $('showAnswerBtn').addEventListener('click', revealCurrentCard);

    $('ratingButtonsWrap').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-rating]');
      if (!btn) return;
      rateCurrentCard(btn.dataset.rating);
    });

    $('undoRatingBtn').addEventListener('click', undoRating);
    $('studyFocusBtn').addEventListener('click', () => {
      const focus = document.documentElement.dataset.focus !== 'on';
      document.documentElement.dataset.focus = focus ? 'on' : 'off';
      $('studyFocusBtn').textContent = focus ? 'Exit focus view' : 'Focus view';
      $('studyFocusBtn').setAttribute('aria-pressed', focus);
    });
    $('studyFullscreenBtn').hidden = !document.fullscreenEnabled;
    $('studyFullscreenBtn').addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch (err) {
        showAlert(err.message);
      }
    });
    document.addEventListener('fullscreenchange', () => {
      $('studyFullscreenBtn').setAttribute('aria-pressed', Boolean(document.fullscreenElement));
      $('studyFullscreenBtn').textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
    });
    $('bookmarkBtn').addEventListener('click', () => {
      const card = state.session?.queue[0];
      if (!card) return;
      const info = state.preferences.cards[card.card_id] || state.preferences.cards[card.legacyId] || {};
      saveCardPreference(card, { bookmarked: !info.bookmarked });
      renderStudyControls(state.session, card);
    });
    $('cardNoteInput').addEventListener('input', (event) => {
      const card = state.session?.queue[0];
      if (card) saveCardPreference(card, { note: event.target.value });
    });
    window.setInterval(updateTimer, 1000);
    $('motionSelect').addEventListener('change', (e) => updateSettings({ motion: e.target.value }));
    $('dailyGoalInput').addEventListener('change', (e) => updateSettings({ dailyGoal: Number(e.target.value) }));
    $('flipCheckbox').addEventListener('change', (e) => updateSettings({ flipShortCards: e.target.checked }));
    $('timerCheckbox').addEventListener('change', (e) => updateSettings({ showTimer: e.target.checked }));

    $('analyticsDeckFilter').addEventListener('change', (e) => loadAnalytics(e.target.value));
    $('analyticsPracticeWeakBtn').addEventListener('click', () => {
      const selected = $('analyticsDeckFilter').value || 'ALL';
      startStudy({ deck: selected, mode: 'weak', order: 'weakest-first' });
    });

    $('partsRankingContainer').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action="practice-part"]');
      if (!btn) return;
      startStudy({
        deck: btn.dataset.deck,
        part: btn.dataset.part,
        mode: 'exam',
        order: 'weakest-first',
      });
    });

    $('focusQuestionsContainer').addEventListener('toggle', (e) => {
      if (e.target.open) motion.enter(e.target.querySelector('.q-answer-drawer'), 'reveal');
    }, true);

    $('themeSwatchGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-theme-id]');
      if (!btn) return;
      updateSettings({ theme: btn.dataset.themeId });
    });

    $('fontFamilySelect').addEventListener('change', (e) => updateSettings({ fontFamily: e.target.value }));
    $('fontSizeSlider').addEventListener('input', (e) => {
      const val = Number(e.target.value);
      $('fontSizeValue').textContent = `${val}px`;
      document.documentElement.style.setProperty('--card-font-size', `${val}px`);
    });
    $('fontSizeSlider').addEventListener('change', (e) => updateSettings({ fontSize: Number(e.target.value) }));
    $('cardWidthSelect').addEventListener('change', (e) => updateSettings({ cardWidth: e.target.value }));

    $('orderModeSelect').addEventListener('change', (e) => {
      const mode = e.target.value;
      updateSettings({ orderMode: mode, shuffle: mode === 'shuffle' });
    });
    $('shuffleCheckbox').addEventListener('change', (e) => {
      const checked = e.target.checked;
      updateSettings({ shuffle: checked, orderMode: checked ? 'shuffle' : 'standard' });
    });
    $('dailyNewLimitInput').addEventListener('change', (e) => {
      updateSettings({ dailyNewLimit: Number(e.target.value) });
    });
    $('saveDecksDirBtn').addEventListener('click', () => {
      updateSettings({ decksDir: $('decksDirInput').value.trim() });
    });

    document.addEventListener('keydown', (e) => {
      if (state.view !== 'study' || !state.session || state.session.finished || !state.session.queue.length) return;
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey ||
        ['input', 'textarea', 'select', 'summary'].includes(tag) || e.target?.isContentEditable) return;

      if (e.code === 'Space') {
        if (!state.session.revealed && (tag !== 'button' || e.target.id === 'showAnswerBtn')) {
          e.preventDefault();
          revealCurrentCard();
        }
      } else if (e.key === '1' && state.session.revealed) {
        rateCurrentCard('again');
      } else if (e.key === '2' && state.session.revealed) {
        rateCurrentCard('hard');
      } else if (e.key === '3' && state.session.revealed) {
        rateCurrentCard('good');
      } else if (e.key === '4' && state.session.revealed) {
        rateCurrentCard('easy');
      } else if ((e.key === 's' || e.key === 'S') && !e.ctrlKey && !e.metaKey) {
        toggleSessionShuffle();
      }
    });
  }

  async function init() {
    bindEvents();
    restoreSession();
    try {
      await loadSettings();
      await loadDecks();
    } catch (err) {
      showAlert(err.message);
    }
  }

  init();
})();
