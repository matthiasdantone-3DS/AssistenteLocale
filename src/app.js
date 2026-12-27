import { decideRoute, MODEL_LABELS, LARGE_THRESHOLD, MAX_SCORE } from './router.js';
import {
  MODELS,
  SYSTEM_PROMPT,
  detectDevice,
  getRuntimeConfig,
  formatSize,
} from './models.js';
import { renderMarkdown, escapeHtml } from './markdown.js';
import { loadState, saveState, clearState, sanitizeState, makeId } from './storage.js';
import { ChatEngine } from './engine.js';

const ICON_SPARK =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3.2c.45 4.2 2.1 5.85 6.3 6.3-4.2.45-5.85 2.1-6.3 6.3-.45-4.2-2.1-5.85-6.3-6.3 4.2-.45 5.85-2.1 6.3-6.3Z" fill="currentColor"/><path d="M18.2 14.6c.18 1.65.78 2.25 2.43 2.43-1.65.18-2.25.78-2.43 2.43-.18-1.65-.78-2.25-2.43-2.43 1.65-.18 2.25-.78 2.43-2.43Z" fill="currentColor"/></svg>';
const ICON_COPY =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="10.5" height="11.5" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M15.5 8.5V6.6A2.1 2.1 0 0 0 13.4 4.5H6.6A2.1 2.1 0 0 0 4.5 6.6v6.8c0 1.15.95 2.1 2.1 2.1h1.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const ICON_CHECK =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.8 4.3 4.2L19 6.8" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const state = {
  messages: [],
  mode: 'auto',
  device: { kind: 'wasm', hasWebGPU: false, f16: false },
  deviceReady: false,
  devicePromise: null,
  generating: false,
  currentTurn: null,
  stickToBottom: true,
  view: 'chat',
};

const el = {};

function cacheElements() {
  const ids = [
    'devicePill', 'deviceText', 'newChatBtn', 'view-chat', 'view-how', 'messagesScroll', 'emptyState',
    'messageList', 'predictBar', 'composerForm', 'promptInput', 'sendBtn', 'stopBtn', 'cpuWarning',
    'suggestions', 'testerInput', 'testerResult', 'testerExamples', 'howDeviceNote', 'confirmDialog',
    'cancelClearBtn', 'confirmClearBtn', 'srAnnounce',
  ];
  for (const id of ids) el[id] = document.getElementById(id);
  el.modeBtns = [...document.querySelectorAll('.mode-btn')];
  el.viewLinks = [...document.querySelectorAll('[data-view-link]')];
}

/* ------------------------------ utilità UI ------------------------------ */

function isCoarsePointer() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

function largeAvailable() {
  return state.deviceReady ? state.device.hasWebGPU : true;
}

function pillHtml(model) {
  const safeModel = model === 'large' ? 'large' : 'small';
  return `<span class="model-pill model-pill--${safeModel}"><span class="pill-dot" aria-hidden="true"></span>${MODEL_LABELS[safeModel]}</span>`;
}

function formatDuration(ms) {
  const value = Number(ms) || 0;
  if (value < 1000) return `${Math.max(1, Math.round(value))} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1).replace('.', ',')} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return `${minutes} min ${rest} s`;
}

function signalChipsHtml(signals) {
  return (signals || [])
    .map((signal) => {
      const minus = signal.points < 0 ? ' signal-chip--minus' : '';
      const points = signal.points > 0 ? `+${signal.points}` : String(signal.points);
      return `<span class="signal-chip${minus}"><span class="signal-chip-label">${escapeHtml(signal.label)}</span><b class="signal-chip-points">${points}</b></span>`;
    })
    .join('');
}

function errorMessage(code, modelKey) {
  const name = MODEL_LABELS[modelKey] || 'scelto';
  switch (code) {
    case 'network':
      return 'Non riesco a scaricare il modello. Controlla la connessione a Internet e riprova.';
    case 'memory':
      return modelKey === 'large'
        ? 'La memoria del dispositivo non basta per il modello Potente. Prova con il Leggero, chiudi altre schede o usa un browser con WebGPU.'
        : 'La memoria del dispositivo non basta. Chiudi altre schede o altre app e riprova.';
    case 'webgpu':
      return 'WebGPU non è riuscito ad avviare il modello e il tentativo sulla CPU non è riuscito. Aggiorna il browser o prova il modello Leggero.';
    case 'wasm':
      return 'Il motore della CPU (WASM) non si è avviato. Ricarica la pagina o aggiorna il browser e riprova.';
    case 'empty':
      return 'Il modello non ha prodotto una risposta. Prova a riformulare la domanda.';
    case 'worker':
      return 'Il motore locale non si è avviato. La libreria arriva da Internet al primo avvio: controlla la connessione e ricarica la pagina.';
    default:
      return 'Qualcosa è andato storto durante la generazione. Riprova; se succede ancora, prova il modello Leggero.';
  }
}

function statsText(msg) {
  if (msg.status === 'done' && msg.elapsedMs > 0) {
    return `Risposta generata in ${formatDuration(msg.elapsedMs)}`;
  }
  if (msg.status === 'stopped') return 'Interrotta da te';
  if (msg.status === 'error') return 'Errore';
  return '';
}

function runtimeChipText(msg) {
  if (!msg.runtimeLabel) return '';
  const slow = msg.model === 'large' && msg.runtimeLabel.includes('CPU');
  return `via ${msg.runtimeLabel}${slow ? ' · può essere lento' : ''}`;
}

function announce(text) {
  if (!el.srAnnounce) return;
  el.srAnnounce.textContent = '';
  window.setTimeout(() => {
    el.srAnnounce.textContent = text;
  }, 30);
}

/* ------------------------------ rendering ------------------------------ */

function userMessageHtml(msg) {
  return `<article class="message message--user" data-id="${escapeHtml(msg.id)}">
    <div class="user-bubble">${escapeHtml(msg.content).replace(/\n/g, '<br>')}</div>
  </article>`;
}

function assistantMetaHtml(msg) {
  const origin = msg.forced ? 'Forzato da te' : 'Scelto in automatico';
  const runtimeText = runtimeChipText(msg);
  const slow = msg.model === 'large' && String(msg.runtimeLabel || '').includes('CPU');
  const signals = Array.isArray(msg.signals) ? msg.signals : [];
  return `<header class="answer-head">
      <div class="answer-head-main">
        ${pillHtml(msg.model)}
        <span class="origin-chip">${origin}</span>
        <span class="score-chip">${msg.score}/${MAX_SCORE} · ${escapeHtml(msg.difficulty?.label || '')}</span>
      </div>
      <span class="runtime-chip${slow ? ' runtime-chip--slow' : ''}" ${runtimeText ? '' : 'hidden'}>${escapeHtml(runtimeText)}</span>
    </header>
    <div class="rationale">
      <span class="rationale-mark" aria-hidden="true">?</span>
      <p><strong>Perché:</strong> ${escapeHtml(msg.summary || '')}</p>
    </div>
    ${signals.length ? `<div class="signals" aria-label="Segnali usati per la scelta">${signalChipsHtml(signals)}</div>` : ''}`;
}

function buildAssistantHtml(msg, { pending = false } = {}) {
  const hasContent = Boolean(msg.content && msg.content.trim());
  const isError = msg.status === 'error';
  const isStopped = msg.status === 'stopped';
  const stats = statsText(msg);
  return `<article class="message message--assistant" data-id="${escapeHtml(msg.id)}">
    <div class="assistant-mark" aria-hidden="true">${ICON_SPARK}</div>
    <div class="answer-card">
      ${assistantMetaHtml(msg)}
      <div class="answer-loader" ${pending ? '' : 'hidden'}>
        <div class="loader-row">
          <span class="spinner" aria-hidden="true"></span>
          <span class="loader-text">Preparo il modello…</span>
          <strong class="loader-percent"></strong>
        </div>
        <progress class="loader-progress" max="100" value="0" aria-label="Avanzamento del caricamento del modello"></progress>
        <p class="loader-note"></p>
      </div>
      <div class="answer-content markdown" ${hasContent ? '' : 'hidden'}>${hasContent ? renderMarkdown(msg.content) : ''}</div>
      <div class="answer-error" ${isError ? '' : 'hidden'} role="alert">
        <span class="error-icon" aria-hidden="true">!</span>
        <div>
          <strong>Non è andata a buon fine.</strong>
          <p>${escapeHtml(errorMessage(msg.errorCode, msg.model))}</p>
        </div>
      </div>
      <p class="answer-stopped" ${isStopped ? '' : 'hidden'}>Risposta interrotta. Puoi farmi di nuovo la domanda o continuare da qui.</p>
      <footer class="answer-footer">
        <span class="answer-stats">${escapeHtml(stats)}</span>
        <button type="button" class="copy-btn" data-copy ${hasContent ? '' : 'hidden'} aria-label="Copia la risposta">${ICON_COPY}<span class="copy-label">Copia</span></button>
      </footer>
    </div>
  </article>`;
}

function renderMessages({ keepScroll = false } = {}) {
  const hasMessages = state.messages.length > 0 || state.generating;
  el.emptyState.hidden = hasMessages;
  el.messageList.hidden = !hasMessages;
  el.messageList.innerHTML = state.messages
    .map((msg) => (msg.role === 'user' ? userMessageHtml(msg) : buildAssistantHtml(msg)))
    .join('');
  updateNewChatButton();
  if (hasMessages && !keepScroll) {
    requestAnimationFrame(() => {
      if (state.stickToBottom) scrollToBottom();
    });
  }
}

function scrollToBottom() {
  if (!el.messagesScroll) return;
  el.messagesScroll.scrollTop = el.messagesScroll.scrollHeight;
}

function updateNewChatButton() {
  if (!el.newChatBtn) return;
  el.newChatBtn.hidden = !(state.messages.length > 0 || state.generating);
}

/* ------------------------------ previsione e modalità ------------------------------ */

function getLastAssistantModel() {
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const msg = state.messages[i];
    if (msg.role === 'assistant' && msg.status === 'done') return msg.model;
  }
  return null;
}

function updatePrediction() {
  if (!el.predictBar) return;

  if (state.generating && state.currentTurn) {
    const pending = state.currentTurn.pending;
    const preparing = state.currentTurn.stage === 'loading' || state.currentTurn.stage === 'fallback';
    const label = preparing ? 'Sto preparando:' : 'Sta rispondendo:';
    el.predictBar.innerHTML = `<span class="predict-label predict-label--live"><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span>${label}</span> ${pillHtml(pending.model)} <span class="predict-why">${escapeHtml(pending.summary)}</span>`;
    el.predictBar.dataset.model = pending.model;
    return;
  }

  const text = el.promptInput.value.trim();
  if (!text) {
    if (state.mode === 'auto') {
      el.predictBar.innerHTML = '<span class="predict-hint"><strong>Scelgo io:</strong> <span class="inline-pill inline-pill--small">Leggero</span> per le richieste facili, <span class="inline-pill inline-pill--large">Potente</span> per quelle difficili.</span>';
    } else {
      el.predictBar.innerHTML = `<span class="predict-hint"><strong>Modello forzato:</strong> ${pillHtml(state.mode)} <span class="predict-why">La scelta automatica è disattivata.</span></span>`;
    }
    el.predictBar.dataset.model = state.mode === 'auto' ? '' : state.mode;
    return;
  }

  const route = decideRoute(text, {
    mode: state.mode,
    lastModel: getLastAssistantModel(),
    largeAvailable: largeAvailable(),
  });
  if (route.forced) {
    el.predictBar.innerHTML = `<span class="predict-label">Modello forzato:</span> ${pillHtml(route.model)} <span class="predict-why">In automatico avrei scelto ${MODEL_LABELS[route.autoModel]} (${route.autoScore}/${MAX_SCORE}).</span>`;
  } else {
    el.predictBar.innerHTML = `<span class="predict-label">Modello previsto:</span> ${pillHtml(route.model)} <span class="predict-why">${escapeHtml(route.summary)}</span>`;
  }
  el.predictBar.dataset.model = route.model;
}

function syncModeButtons() {
  for (const btn of el.modeBtns) {
    const active = btn.dataset.mode === state.mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
}

function updateCpuWarning() {
  if (!el.cpuWarning) return;
  el.cpuWarning.hidden = !(state.mode === 'large' && state.deviceReady && !state.device.hasWebGPU);
}

function setMode(mode) {
  if (!['auto', 'small', 'large'].includes(mode)) return;
  state.mode = mode;
  syncModeButtons();
  updateCpuWarning();
  updatePrediction();
  persist();
  if (state.view === 'how') renderTester();
}

function updateSuggestions() {
  if (!el.suggestions) return;
  for (const btn of el.suggestions.querySelectorAll('.suggestion')) {
    const prompt = btn.dataset.prompt || '';
    const route = decideRoute(prompt, { mode: 'auto', lastModel: null, largeAvailable: largeAvailable() });
    const pill = btn.querySelector('.suggestion-pill');
    if (!pill) continue;
    pill.className = `suggestion-pill mini-pill mini-pill--${route.model}`;
    pill.textContent = route.fallback ? `${MODEL_LABELS[route.model]} · CPU` : MODEL_LABELS[route.model];
    btn.title = route.summary;
  }
}

function updateDeviceUi() {
  if (!el.devicePill) return;
  el.devicePill.classList.remove('is-pending', 'is-webgpu', 'is-cpu');

  if (!state.deviceReady) {
    el.devicePill.classList.add('is-pending');
    el.deviceText.textContent = 'Controllo…';
    el.devicePill.title = 'Controllo del dispositivo in corso';
    el.howDeviceNote.textContent = 'Controllo del dispositivo in corso…';
    el.howDeviceNote.classList.remove('is-warning');
    return;
  }

  const hasGpu = state.device.hasWebGPU;
  el.devicePill.classList.add(hasGpu ? 'is-webgpu' : 'is-cpu');
  el.deviceText.textContent = hasGpu ? 'WebGPU attivo' : 'Solo CPU';
  el.devicePill.title = hasGpu
    ? 'WebGPU disponibile: il modello Potente può essere scelto in automatico.'
    : 'WebGPU non disponibile: in automatico uso il modello Leggero anche per le domande difficili.';

  if (hasGpu) {
    el.howDeviceNote.innerHTML = '<strong>WebGPU disponibile su questo dispositivo.</strong> Il modello Potente può essere scelto in automatico e gira con la quantizzazione q4f16.';
  } else {
    el.howDeviceNote.innerHTML = '<strong>WebGPU non disponibile su questo dispositivo.</strong> In automatico le domande difficili usano il Leggero; puoi forzare il Potente, ma su CPU è lento (circa 1,6 GB).';
  }
  el.howDeviceNote.classList.toggle('is-warning', !hasGpu);
}

function refreshRoutePreviews() {
  updateDeviceUi();
  updateSuggestions();
  updateCpuWarning();
  updatePrediction();
  if (state.view === 'how') renderTester();
}

/* ------------------------------ tester nella pagina Come funziona ------------------------------ */

function renderTester() {
  if (!el.testerResult || !el.testerInput) return;
  const text = el.testerInput.value;

  if (!text.trim()) {
    el.testerResult.dataset.model = '';
    el.testerResult.innerHTML = '<div class="tester-empty">Scrivi una richiesta per vedere il punteggio e il modello scelto.</div>';
    return;
  }

  const route = decideRoute(text, { mode: 'auto', lastModel: null, largeAvailable: largeAvailable() });
  const autoModel = route.autoModel;
  let segments = '';
  for (let index = 0; index < MAX_SCORE; index += 1) {
    segments += `<span class="score-seg${index < route.autoScore ? ' is-filled' : ''}"></span>`;
  }
  const chips = route.autoSignals.length
    ? signalChipsHtml(route.autoSignals)
    : '<span class="tester-none">Nessun segnale: la richiesta è breve e semplice.</span>';
  const fallbackHtml = route.fallback
    ? `<p class="tester-fallback"><strong>Nota:</strong> senza WebGPU, in automatico questa richiesta userebbe il modello Potente (${route.autoScore}/${MAX_SCORE}). Qui risponde il Leggero per evitare blocchi.</p>`
    : '';

  el.testerResult.dataset.model = route.model;
  el.testerResult.innerHTML = `
    <div class="tester-top">
      <div>
        <span class="tester-kicker">${route.fallback ? 'Su questo dispositivo' : 'Risultato'}</span>
        <div class="tester-model-line">${pillHtml(route.model)}<span class="tester-mode">${route.fallback ? 'WebGPU assente' : 'Scelto in automatico'}</span></div>
      </div>
      <div class="tester-score" aria-label="Punteggio di difficoltà ${route.autoScore} su ${MAX_SCORE}"><strong>${route.autoScore}</strong><span>/${MAX_SCORE}</span></div>
    </div>
    <div class="score-track score-track--${autoModel}" role="img" aria-label="Punteggio ${route.autoScore} su ${MAX_SCORE}">${segments}</div>
    <div class="score-scale" aria-hidden="true"><span>Facile</span><span class="score-threshold">soglia ${LARGE_THRESHOLD}</span><span>Difficile</span></div>
    <p class="tester-summary">${escapeHtml(route.summary)}</p>
    <div class="tester-signals">${chips}</div>
    ${fallbackHtml}
  `;
}

/* ------------------------------ persistenza e viste ------------------------------ */

function persist() {
  saveState({ messages: state.messages, mode: state.mode });
}

function applyView() {
  const view = window.location.hash === '#come-funziona' ? 'how' : 'chat';
  state.view = view;
  el['view-chat'].hidden = view !== 'chat';
  el['view-how'].hidden = view !== 'how';
  for (const link of el.viewLinks) {
    const active = link.dataset.viewLink === view;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (view === 'how') {
    renderTester();
    el['view-how'].scrollTop = 0;
  } else {
    updatePrediction();
    if (state.messages.length > 0 || state.generating) {
      requestAnimationFrame(() => {
        if (state.stickToBottom) scrollToBottom();
      });
    }
  }
}

function autoResizePrompt() {
  if (!el.promptInput) return;
  el.promptInput.style.height = 'auto';
  const nextHeight = Math.min(el.promptInput.scrollHeight || 28, 168);
  el.promptInput.style.height = `${Math.max(28, nextHeight)}px`;
}

/* ------------------------------ invio e risposta ------------------------------ */

function loaderCopy(stage, runtimeDevice, modelKey, approxMB) {
  const name = MODEL_LABELS[modelKey];
  const size = formatSize(approxMB);
  if (stage === 'fallback') {
    return {
      title: 'WebGPU non è disponibile per questo modello. Provo con la CPU…',
      note: `Il download riparte con un formato adatto alla CPU (circa ${size}). Può essere più lento.`,
    };
  }
  if (stage === 'ready') {
    return {
      title: 'Modello pronto. Sto scrivendo la risposta…',
      note: 'Ancora un momento: il modello sta leggendo la richiesta e preparando le prime parole.',
    };
  }
  const cpuNote = runtimeDevice === 'wasm'
    ? ' Su questo dispositivo il modello gira su CPU (WASM), quindi la prima risposta può richiedere più tempo.'
    : '';
  return {
    title: `Scarico il modello ${name}…`,
    note: `Circa ${size}. Solo la prima volta: poi il browser riusa i file dalla cache.${cpuNote}`,
  };
}

function setLoaderProgress(turn, value) {
  const progress = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  turn.loaderProgress.value = progress;
  turn.loaderPercent.textContent = `${progress}%`;
  turn.loaderProgress.setAttribute('aria-valuetext', `${progress} per cento`);
}

function setRuntimeChip(turn) {
  const label = turn.runtimeLabel;
  const slow = turn.pending.model === 'large' && turn.runtimeDevice === 'wasm';
  const text = label ? `via ${label}${slow ? ' · può essere lento' : ''}` : '';
  turn.runtimeEl.hidden = !text;
  turn.runtimeEl.textContent = text;
  turn.runtimeEl.classList.toggle('runtime-chip--slow', slow);
}

function setTurnStage(turn, stage) {
  turn.stage = stage;
  turn.loaderEl.hidden = false;
  if (stage !== 'ready') turn.contentEl.hidden = true;
  const copy = loaderCopy(stage, turn.runtimeDevice, turn.pending.model, turn.approxMB);
  turn.loaderText.textContent = copy.title;
  turn.loaderNote.textContent = copy.note;
  turn.loaderEl.dataset.stage = stage;
  if (stage === 'ready') setLoaderProgress(turn, 100);
  else setLoaderProgress(turn, 0);
}

function appendAssistantBubble(pending, runtime) {
  el.messageList.insertAdjacentHTML('beforeend', buildAssistantHtml(pending, { pending: true }));
  const root = el.messageList.lastElementChild;
  return {
    root,
    pending,
    partial: '',
    requestId: null,
    runtimeLabel: runtime.label,
    runtimeDevice: runtime.device,
    approxMB: runtime.approxMB,
    stage: 'loading',
    renderScheduled: false,
    contentEl: root.querySelector('.answer-content'),
    loaderEl: root.querySelector('.answer-loader'),
    loaderText: root.querySelector('.loader-text'),
    loaderPercent: root.querySelector('.loader-percent'),
    loaderProgress: root.querySelector('.loader-progress'),
    loaderNote: root.querySelector('.loader-note'),
    errorEl: root.querySelector('.answer-error'),
    errorTextEl: root.querySelector('.answer-error p'),
    stoppedEl: root.querySelector('.answer-stopped'),
    statsEl: root.querySelector('.answer-stats'),
    runtimeEl: root.querySelector('.runtime-chip'),
    copyBtn: root.querySelector('[data-copy]'),
  };
}

function scheduleTurnRender(turn) {
  if (turn.renderScheduled) return;
  turn.renderScheduled = true;
  requestAnimationFrame(() => {
    turn.renderScheduled = false;
    if (state.currentTurn !== turn) return;
    turn.contentEl.innerHTML = renderMarkdown(turn.partial);
    if (state.stickToBottom) scrollToBottom();
  });
}

function showTurnContent(turn) {
  turn.loaderEl.hidden = true;
  turn.contentEl.hidden = !turn.partial.trim();
  turn.contentEl.innerHTML = renderMarkdown(turn.partial);
}

function setCopyButton(turn, visible) {
  if (!turn.copyBtn) return;
  turn.copyBtn.hidden = !visible;
  const label = turn.copyBtn.querySelector('.copy-label');
  if (label) label.textContent = 'Copia';
  turn.copyBtn.classList.remove('is-copied');
}

function finalizeTurn(turn, status, extra = {}) {
  const message = {
    ...turn.pending,
    content: turn.partial,
    status,
    errorCode: extra.errorCode ?? null,
    elapsedMs: extra.elapsedMs ?? 0,
    runtimeLabel: extra.runtimeLabel ?? turn.runtimeLabel,
  };
  state.messages.push(message);
  state.messages = sanitizeState({ messages: state.messages, mode: state.mode }).messages;
  state.currentTurn = null;
  state.generating = false;
  persist();
  setComposerBusy(false);
  updateNewChatButton();
  updatePrediction();
  if (state.stickToBottom) requestAnimationFrame(scrollToBottom);
}

function resetEngineAfterFatal(data) {
  if (data?.detail) console.warn('[Assistente Locale] Errore del motore:', data.code, data.detail);
}

function handleEngineEvent(data) {
  const turn = state.currentTurn;
  if (!turn || data.requestId !== turn.requestId) return;

  if (data.type === 'status') {
    if (data.stage === 'loading') {
      turn.runtimeLabel = data.runtimeLabel || turn.runtimeLabel;
      turn.runtimeDevice = data.runtimeLabel === 'WebGPU' ? 'webgpu' : 'wasm';
      turn.approxMB = data.approxMB || turn.approxMB;
      turn.pending.runtimeLabel = turn.runtimeLabel;
      setRuntimeChip(turn);
      setTurnStage(turn, 'loading');
      updatePrediction();
    } else if (data.stage === 'fallback') {
      turn.runtimeLabel = data.runtimeLabel || 'CPU (WASM)';
      turn.runtimeDevice = 'wasm';
      turn.approxMB = data.approxMB || turn.approxMB;
      turn.pending.runtimeLabel = turn.runtimeLabel;
      setRuntimeChip(turn);
      setTurnStage(turn, 'fallback');
      updatePrediction();
    } else if (data.stage === 'ready') {
      turn.runtimeLabel = data.runtimeLabel || turn.runtimeLabel;
      turn.runtimeDevice = data.deviceUsed || turn.runtimeDevice;
      turn.pending.runtimeLabel = turn.runtimeLabel;
      turn.pending.runtimeDevice = turn.runtimeDevice;
      setRuntimeChip(turn);
      if (!turn.partial.trim()) setTurnStage(turn, 'ready');
      updatePrediction();
    }
    return;
  }

  if (data.type === 'reset') {
    // WebGPU non è riuscito a generare: il worker riparte dalla CPU.
    turn.partial = '';
    turn.contentEl.innerHTML = '';
    turn.contentEl.hidden = true;
    turn.loaderEl.hidden = false;
    turn.errorEl.hidden = true;
    setCopyButton(turn, false);
    return;
  }

  if (data.type === 'progress') {
    if (!turn.loaderEl.hidden) setLoaderProgress(turn, data.progress);
    return;
  }

  if (data.type === 'token') {
    if (!data.text) return;
    if (!turn.loaderEl.hidden) {
      turn.loaderEl.hidden = true;
      turn.contentEl.hidden = false;
      updatePrediction();
    }
    turn.partial += data.text;
    scheduleTurnRender(turn);
    return;
  }

  if (data.type === 'done') {
    turn.partial = data.text || turn.partial;
    turn.loaderEl.hidden = true;
    turn.contentEl.hidden = !turn.partial.trim();
    turn.contentEl.innerHTML = renderMarkdown(turn.partial);
    if (data.runtimeLabel) turn.runtimeLabel = data.runtimeLabel;
    turn.pending.runtimeLabel = turn.runtimeLabel;
    setRuntimeChip(turn);
    turn.statsEl.textContent = data.elapsedMs > 0 ? `Risposta generata in ${formatDuration(data.elapsedMs)}` : '';
    turn.errorEl.hidden = true;
    setCopyButton(turn, Boolean(turn.partial.trim()));
    const modelLabel = MODEL_LABELS[turn.pending.model];
    finalizeTurn(turn, 'done', {
      elapsedMs: Number(data.elapsedMs) || 0,
      runtimeLabel: turn.runtimeLabel,
    });
    announce(`Risposta del modello ${modelLabel} completata.`);
    return;
  }

  if (data.type === 'error') {
    resetEngineAfterFatal(data);
    turn.loaderEl.hidden = true;
    turn.errorEl.hidden = false;
    turn.errorTextEl.textContent = errorMessage(data.code, turn.pending.model);
    turn.statsEl.textContent = 'Errore';
    if (turn.partial.trim()) {
      turn.contentEl.hidden = false;
      turn.contentEl.innerHTML = renderMarkdown(turn.partial);
    } else {
      turn.contentEl.hidden = true;
    }
    setCopyButton(turn, Boolean(turn.partial.trim()));
    finalizeTurn(turn, 'error', { errorCode: data.code });
    announce('La risposta non è riuscita.');
  }
}

function buildModelMessages(allMessages) {
  const system = { role: 'system', content: SYSTEM_PROMPT };
  const recent = [];
  let budget = 6500;

  for (let index = allMessages.length - 1; index >= 0 && recent.length < 10; index -= 1) {
    const msg = allMessages[index];
    if (!msg.content || !String(msg.content).trim()) continue;
    if (msg.role === 'assistant' && msg.status === 'error') continue;

    let content = String(msg.content);
    if (recent.length === 0) {
      // Il messaggio attuale dell'utente entra sempre, entro il budget.
      content = content.slice(0, budget);
    } else if (content.length > budget) {
      break;
    }
    recent.unshift({ role: msg.role, content });
    budget -= content.length;
  }

  // Il contesto deve iniziare con un messaggio utente.
  while (recent.length > 0 && recent[0].role !== 'user') recent.shift();
  return [system, ...recent];
}

function setComposerBusy(busy) {
  if (!el.sendBtn) return;
  el.sendBtn.hidden = busy;
  el.stopBtn.hidden = !busy;
  for (const btn of el.modeBtns) btn.disabled = busy;
  el.messageList.setAttribute('aria-busy', String(busy));
}

async function handleSend(prefilledText) {
  if (state.generating) return;
  const fromSuggestion = typeof prefilledText === 'string';
  const text = (fromSuggestion ? prefilledText : el.promptInput.value).trim();
  if (!text) {
    if (!fromSuggestion) el.promptInput.focus();
    return;
  }

  if (state.devicePromise) {
    try {
      await state.devicePromise;
    } catch {
      // Se il controllo fallisce, restano i valori di ripiego (solo CPU).
    }
  }

  const route = decideRoute(text, {
    mode: state.mode,
    lastModel: getLastAssistantModel(),
    largeAvailable: largeAvailable(),
  });
  const spec = MODELS[route.model];
  const runtime = getRuntimeConfig(state.device, route.model);
  if (!spec) return;

  const userMessage = { id: makeId(), role: 'user', content: text, createdAt: Date.now() };
  state.messages.push(userMessage);
  state.messages = sanitizeState({ messages: state.messages, mode: state.mode }).messages;

  const pending = {
    id: makeId(),
    role: 'assistant',
    content: '',
    createdAt: Date.now(),
    model: route.model,
    mode: route.mode,
    forced: route.forced,
    fallback: route.fallback,
    score: route.score,
    difficulty: route.difficulty,
    signals: route.signals,
    summary: route.summary,
    autoModel: route.autoModel,
    autoScore: route.autoScore,
    autoSummary: route.autoSummary,
    status: 'done',
    errorCode: null,
    elapsedMs: 0,
    runtimeLabel: runtime.label,
  };

  state.generating = true;
  state.stickToBottom = true;
  if (!fromSuggestion) {
    el.promptInput.value = '';
    autoResizePrompt();
  }

  renderMessages({ keepScroll: false });
  const turn = appendAssistantBubble(pending, runtime);
  turn.requestId = makeId();
  state.currentTurn = turn;
  setTurnStage(turn, 'loading');
  setComposerBusy(true);
  updatePrediction();
  updateNewChatButton();
  persist();
  announce(`Il modello ${MODEL_LABELS[route.model]} sta preparando la risposta.`);
  requestAnimationFrame(scrollToBottom);

  const payloadMessages = buildModelMessages(state.messages);
  try {
    state.engine.generate({
      requestId: turn.requestId,
      modelKey: route.model,
      runtime,
      messages: payloadMessages,
      options: { maxNewTokens: runtime.maxNewTokens },
    });
  } catch (error) {
    handleEngineEvent({
      type: 'error',
      requestId: turn.requestId,
      code: 'worker',
      detail: String(error?.message || error),
    });
  }
}

function handleStop() {
  const turn = state.currentTurn;
  if (!turn || !state.generating) return;
  state.engine.stop();
  turn.loaderEl.hidden = true;
  turn.errorEl.hidden = true;
  if (turn.partial.trim()) {
    turn.contentEl.hidden = false;
    turn.contentEl.innerHTML = renderMarkdown(turn.partial);
  } else {
    turn.contentEl.hidden = true;
  }
  turn.stoppedEl.hidden = false;
  turn.statsEl.textContent = 'Interrotta da te';
  setCopyButton(turn, Boolean(turn.partial.trim()));
  finalizeTurn(turn, 'stopped', { errorCode: null, elapsedMs: 0 });
  announce('Risposta interrotta.');
}

/* ------------------------------ copia e nuova chat ------------------------------ */

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.className = 'sr-only';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

async function handleMessageListClick(event) {
  const btn = event.target.closest('[data-copy]');
  if (!btn) return;
  const article = btn.closest('.message');
  if (!article) return;
  const id = article.dataset.id;
  let text = '';
  if (state.currentTurn && state.currentTurn.pending.id === id) {
    text = state.currentTurn.partial;
  } else {
    text = state.messages.find((msg) => msg.id === id)?.content || '';
  }
  if (!text.trim()) return;

  const ok = await copyText(text);
  if (!ok) {
    btn.classList.remove('is-copied');
    return;
  }
  const label = btn.querySelector('.copy-label');
  btn.classList.add('is-copied');
  btn.innerHTML = `${ICON_CHECK}<span class="copy-label">Copiato</span>`;
  window.setTimeout(() => {
    if (!btn.isConnected) return;
    btn.classList.remove('is-copied');
    btn.innerHTML = `${ICON_COPY}<span class="copy-label">Copia</span>`;
  }, 1600);
}

function openClearDialog() {
  if (!(state.messages.length > 0 || state.generating)) return;
  if (typeof el.confirmDialog.showModal === 'function') {
    if (!el.confirmDialog.open) el.confirmDialog.showModal();
  } else if (window.confirm('Iniziare una nuova chat? La conversazione salvata verrà cancellata.')) {
    confirmClear();
  }
}

function confirmClear() {
  if (state.generating || state.currentTurn) state.engine.stop();
  state.currentTurn = null;
  state.generating = false;
  state.messages = [];
  state.stickToBottom = true;
  clearState();
  if (el.confirmDialog.open) el.confirmDialog.close();
  setComposerBusy(false);
  syncModeButtons();
  updateCpuWarning();
  renderMessages();
  updateNewChatButton();
  updatePrediction();
  autoResizePrompt();
  announce('Chat cancellata. Puoi iniziare una nuova conversazione.');
  if (!isCoarsePointer()) el.promptInput.focus();
}

/* ------------------------------ eventi e avvio ------------------------------ */

function bindEvents() {
  window.addEventListener('hashchange', applyView);

  el.composerForm.addEventListener('submit', (event) => {
    event.preventDefault();
    handleSend();
  });

  el.promptInput.addEventListener('input', () => {
    autoResizePrompt();
    updatePrediction();
  });

  el.promptInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !isCoarsePointer()) {
      event.preventDefault();
      if (!state.generating) handleSend();
    }
  });

  el.stopBtn.addEventListener('click', handleStop);
  for (const btn of el.modeBtns) {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      setMode(btn.dataset.mode);
    });
  }

  el.newChatBtn.addEventListener('click', openClearDialog);
  el.cancelClearBtn.addEventListener('click', () => el.confirmDialog.close());
  el.confirmClearBtn.addEventListener('click', confirmClear);
  el.confirmDialog.addEventListener('click', (event) => {
    if (event.target === el.confirmDialog) el.confirmDialog.close();
  });
  el.confirmDialog.addEventListener('cancel', () => {
    // Esc: il dialog si chiude da solo.
  });

  el.messageList.addEventListener('click', (event) => {
    handleMessageListClick(event);
  });

  el.messagesScroll.addEventListener(
    'scroll',
    () => {
      const distance = el.messagesScroll.scrollHeight - el.messagesScroll.scrollTop - el.messagesScroll.clientHeight;
      state.stickToBottom = distance < 90;
    },
    { passive: true },
  );

  el.suggestions.addEventListener('click', (event) => {
    const btn = event.target.closest('.suggestion');
    if (!btn || state.generating) return;
    handleSend(btn.dataset.prompt || '');
  });

  el.testerInput.addEventListener('input', renderTester);
  el.testerExamples.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-tester-prompt]');
    if (!btn) return;
    el.testerInput.value = btn.dataset.testerPrompt || '';
    renderTester();
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'https:') return;
  navigator.serviceWorker.register('./sw.js').catch(() => {
    // La PWA funziona anche senza service worker: nessun errore visibile.
  });
}

async function init() {
  cacheElements();
  state.engine = new ChatEngine(handleEngineEvent);

  const saved = loadState();
  state.messages = saved.messages;
  state.mode = saved.mode;

  bindEvents();
  syncModeButtons();
  autoResizePrompt();
  renderMessages();
  updateNewChatButton();
  updatePrediction();
  applyView();
  updateSuggestions();
  updateCpuWarning();
  updateDeviceUi();

  state.devicePromise = detectDevice()
    .then((device) => {
      state.device = device;
      state.deviceReady = true;
      refreshRoutePreviews();
      return device;
    })
    .catch(() => {
      state.device = { kind: 'wasm', hasWebGPU: false, f16: false };
      state.deviceReady = true;
      refreshRoutePreviews();
      return state.device;
    });

  registerServiceWorker();
}

init();
