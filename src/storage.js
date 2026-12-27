/**
 * Persistenza locale della conversazione (localStorage).
 * Non viene inviato nulla a un server e non esistono account o password.
 */

export const STORAGE_KEY = 'assistente-locale:v1';
export const MAX_MESSAGES = 40;
const VALID_MODES = new Set(['auto', 'small', 'large']);
const VALID_MODELS = new Set(['small', 'large']);
const VALID_STATUS = new Set(['done', 'error', 'stopped']);

export function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function clampText(value, max = 50000) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function sanitizeSignal(signal) {
  if (!signal || typeof signal !== 'object') return null;
  const label = clampText(signal.label, 240);
  if (!label) return null;
  const points = Number(signal.points);
  return {
    id: clampText(signal.id, 40) || 'signal',
    label,
    points: Number.isFinite(points) ? Math.max(-5, Math.min(10, points)) : 0,
  };
}

function sanitizeMessage(message) {
  if (!message || typeof message !== 'object') return null;
  const role = message.role === 'user' || message.role === 'assistant' ? message.role : null;
  if (!role) return null;
  const content = clampText(message.content);
  if (role === 'user') {
    return {
      id: clampText(message.id, 80) || makeId(),
      role,
      content,
      createdAt: Number.isFinite(Number(message.createdAt)) ? Number(message.createdAt) : Date.now(),
    };
  }

  const clean = {
    id: clampText(message.id, 80) || makeId(),
    role,
    content,
    createdAt: Number.isFinite(Number(message.createdAt)) ? Number(message.createdAt) : Date.now(),
    model: VALID_MODELS.has(message.model) ? message.model : 'small',
    mode: VALID_MODES.has(message.mode) ? message.mode : 'auto',
    forced: Boolean(message.forced),
    fallback: message.fallback === 'no-webgpu' ? 'no-webgpu' : null,
    score: Math.max(0, Math.min(10, Number(message.score) || 0)),
    difficulty: {
      key: clampText(message.difficulty?.key, 30) || 'facile',
      label: clampText(message.difficulty?.label, 40) || 'Facile',
    },
    signals: Array.isArray(message.signals)
      ? message.signals.map(sanitizeSignal).filter(Boolean).slice(0, 16)
      : [],
    summary: clampText(message.summary, 900),
    autoModel: VALID_MODELS.has(message.autoModel) ? message.autoModel : 'small',
    autoScore: Math.max(0, Math.min(10, Number(message.autoScore) || 0)),
    autoSummary: clampText(message.autoSummary, 900),
    status: VALID_STATUS.has(message.status) ? message.status : 'done',
    errorCode: clampText(message.errorCode, 30) || null,
    elapsedMs: Math.max(0, Number(message.elapsedMs) || 0),
    runtimeLabel: clampText(message.runtimeLabel, 40) || '',
  };
  return clean;
}

/**
 * Ripulisce lo stato letto da localStorage e tiene solo le ultime 40 messaggi.
 */
export function sanitizeState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  let messages = Array.isArray(source.messages)
    ? source.messages.map(sanitizeMessage).filter(Boolean)
    : [];

  if (messages.length > MAX_MESSAGES) {
    messages = messages.slice(-MAX_MESSAGES);
  }
  // La conversazione deve iniziare con un messaggio dell'utente.
  while (messages.length > 0 && messages[0].role !== 'user') {
    messages.shift();
  }

  return {
    messages,
    mode: VALID_MODES.has(source.mode) ? source.mode : 'auto',
  };
}

export function loadState(storage = globalThis.localStorage) {
  try {
    if (!storage) return sanitizeState(null);
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return sanitizeState(null);
    return sanitizeState(JSON.parse(raw));
  } catch {
    return sanitizeState(null);
  }
}

export function saveState(state, storage = globalThis.localStorage) {
  try {
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitizeState(state)));
    return true;
  } catch {
    return false;
  }
}

export function clearState(storage = globalThis.localStorage) {
  try {
    if (storage) storage.removeItem(STORAGE_KEY);
  } catch {
    // Se lo storage non è disponibile, la chat funziona comunque in memoria.
  }
}
