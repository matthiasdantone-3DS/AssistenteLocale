/**
 * Web Worker: scarica i modelli e genera le risposte senza bloccare l'interfaccia.
 * Libreria e pesi arrivano da CDN pubblici (jsDelivr e Hugging Face).
 * Il testo della conversazione non viene mai inviato a nessun server.
 */
import { pipeline, TextStreamer, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';
import { MODELS, GENERATION_SETTINGS, getRuntimeConfig } from './models.js';

env.allowLocalModels = false;
env.useBrowserCache = true;

let current = null;
let chain = Promise.resolve();

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type !== 'generate') return;
  chain = chain.then(() => handleGenerate(data)).catch(() => {
    // Ogni errore viene già segnalato al thread principale.
  });
});

function post(payload) {
  self.postMessage(payload);
}

function classifyError(error) {
  const detail = String(error?.message || error || 'Errore sconosciuto').slice(0, 700);
  if (/dynamically imported module: blob:|no available backend|wasm.*(failed|cannot|error)/i.test(detail)) {
    return { code: 'wasm', detail };
  }
  if (/quota|out of memory|memory|allocation|alloc|device lost|oom|buffer size|bad_alloc/i.test(detail)) {
    return { code: 'memory', detail };
  }
  if (/fetch|network|failed to fetch|load failed|cors|404|503|module script|importing/i.test(detail)) {
    return { code: 'network', detail };
  }
  if (/webgpu|shader|adapter|pipeline|device/i.test(detail)) {
    return { code: 'webgpu', detail };
  }
  return { code: 'unknown', detail };
}

async function disposeCurrent() {
  if (current?.pipe?.dispose) {
    try {
      await current.pipe.dispose();
    } catch {
      // Se dispose non è disponibile, il garbage collector libererà la memoria.
    }
  }
  current = null;
}

function loadOnce({ requestId, modelKey, runtime }) {
  const spec = MODELS[modelKey];
  let sawTotal = false;
  let lastSentAt = 0;
  let lastValue = -1;

  const report = (value) => {
    const progress = Math.max(0, Math.min(99, Math.round(Number(value) || 0)));
    const now = Date.now();
    if (progress === lastValue) return;
    if (now - lastSentAt < 140 && progress < 99) return;
    lastSentAt = now;
    lastValue = progress;
    post({ type: 'progress', requestId, progress });
  };

  const progress_callback = (info) => {
    if (!info || typeof info !== 'object') return;
    if (info.status === 'progress_total') {
      sawTotal = true;
      report(info.progress);
    } else if (!sawTotal && info.status === 'progress' && /\.onnx(_data)?$/i.test(info.file || '')) {
      report(info.progress);
    } else if (info.status === 'ready') {
      report(100);
    }
  };

  return pipeline('text-generation', spec.repo, {
    device: runtime.device,
    dtype: runtime.dtype,
    progress_callback,
  });
}

function markReady(requestId, modelKey, pipe, usedRuntime, fallbackUsed) {
  current = {
    key: `${modelKey}:${usedRuntime.device}:${usedRuntime.dtype}`,
    pipe,
    usedRuntime,
    fallbackUsed,
  };
  post({
    type: 'status',
    requestId,
    stage: 'ready',
    modelKey,
    runtimeLabel: usedRuntime.label,
    deviceUsed: usedRuntime.device,
    dtypeUsed: usedRuntime.dtype,
    fallbackUsed,
  });
  return { pipe, usedRuntime, fallbackUsed };
}

async function fallbackToWasm(requestId, modelKey, detail) {
  await disposeCurrent();
  const alt = getRuntimeConfig({ kind: 'wasm' }, modelKey);
  post({
    type: 'status',
    requestId,
    stage: 'fallback',
    modelKey,
    runtimeLabel: alt.label,
    approxMB: alt.approxMB,
    detail: String(detail || '').slice(0, 300),
  });
  const pipe = await loadOnce({ requestId, modelKey, runtime: alt });
  return markReady(requestId, modelKey, pipe, alt, true);
}

async function ensurePipeline(request) {
  const { requestId, modelKey, runtime } = request;
  const key = `${modelKey}:${runtime.device}:${runtime.dtype}`;
  if (current && current.key === key) {
    return { pipe: current.pipe, usedRuntime: current.usedRuntime, fallbackUsed: current.fallbackUsed };
  }

  await disposeCurrent();

  post({
    type: 'status',
    requestId,
    stage: 'loading',
    modelKey,
    runtimeLabel: runtime.label,
    approxMB: runtime.approxMB,
  });

  let pipe;
  try {
    pipe = await loadOnce({ requestId, modelKey, runtime });
  } catch (error) {
    const info = classifyError(error);
    if (runtime.device === 'webgpu' && info.code !== 'network') {
      return fallbackToWasm(requestId, modelKey, info.detail);
    }
    throw error;
  }
  return markReady(requestId, modelKey, pipe, runtime, false);
}

function extractFinalText(streamed, result) {
  if (streamed && streamed.trim()) return streamed;
  const generated = result?.[0]?.generated_text;
  if (Array.isArray(generated)) {
    const last = generated[generated.length - 1];
    if (typeof last?.content === 'string') return last.content;
  }
  if (typeof generated === 'string') return generated;
  return streamed || '';
}

async function generateWith(pipe, usedRuntime, requestId, messages, options = {}) {
  let streamed = '';
  let chunks = 0;
  const startedAt = performance.now();

  try {
    const streamer = new TextStreamer(pipe.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (text) => {
        if (!text) return;
        streamed += text;
        chunks += 1;
        post({ type: 'token', requestId, text });
      },
    });

    const temperature = Number.isFinite(options.temperature) ? options.temperature : GENERATION_SETTINGS.temperature;
    const topP = Number.isFinite(options.topP) ? options.topP : GENERATION_SETTINGS.topP;
    const repetitionPenalty = Number.isFinite(options.repetitionPenalty)
      ? options.repetitionPenalty
      : GENERATION_SETTINGS.repetitionPenalty;
    const maxNewTokens = Math.max(32, Math.min(1200, Number(options.maxNewTokens) || usedRuntime.maxNewTokens));

    const generationOptions = {
      max_new_tokens: maxNewTokens,
      do_sample: temperature > 0,
      repetition_penalty: repetitionPenalty,
      streamer,
    };
    if (temperature > 0) {
      generationOptions.temperature = temperature;
      generationOptions.top_p = topP;
    }

    const result = await pipe(messages, generationOptions);
    return {
      ok: true,
      text: extractFinalText(streamed, result),
      elapsedMs: Math.round(performance.now() - startedAt),
      chunks,
    };
  } catch (error) {
    return { ok: false, error };
  }
}

async function handleGenerate(request) {
  const { requestId, modelKey, messages, options = {} } = request;
  const spec = MODELS[modelKey];
  const runtime = request.runtime;
  if (!spec || !runtime) {
    post({ type: 'error', requestId, code: 'unknown', detail: 'Richiesta non valida.' });
    return;
  }

  let ready;
  try {
    ready = await ensurePipeline(request);
  } catch (error) {
    const info = classifyError(error);
    post({ type: 'error', requestId, code: info.code, detail: info.detail, modelKey });
    return;
  }

  let attempt = await generateWith(ready.pipe, ready.usedRuntime, requestId, messages, options);

  if (!attempt.ok) {
    const firstInfo = classifyError(attempt.error);
    const canFallback =
      ready.usedRuntime.device === 'webgpu' && firstInfo.code !== 'network' && firstInfo.code !== 'empty';

    if (!canFallback) {
      post({
        type: 'error',
        requestId,
        code: firstInfo.code,
        detail: firstInfo.detail,
        modelKey,
        runtimeLabel: ready.usedRuntime.label,
      });
      return;
    }

    // WebGPU ha caricato il modello ma non è riuscito a generare: si riparte
    // da zero sulla CPU, svuotando l'eventuale testo parziale nell'interfaccia.
    post({ type: 'reset', requestId, reason: 'webgpu-generation' });

    try {
      ready = await fallbackToWasm(requestId, modelKey, firstInfo.detail);
    } catch (fallbackError) {
      const fallbackInfo = classifyError(fallbackError);
      post({
        type: 'error',
        requestId,
        code: fallbackInfo.code,
        detail: fallbackInfo.detail,
        modelKey,
        runtimeLabel: 'CPU (WASM)',
      });
      return;
    }

    attempt = await generateWith(ready.pipe, ready.usedRuntime, requestId, messages, options);
    if (!attempt.ok) {
      const secondInfo = classifyError(attempt.error);
      post({
        type: 'error',
        requestId,
        code: secondInfo.code,
        detail: secondInfo.detail,
        modelKey,
        runtimeLabel: ready.usedRuntime.label,
      });
      return;
    }
  }

  if (!attempt.text.trim()) {
    post({
      type: 'error',
      requestId,
      code: 'empty',
      detail: 'Il modello non ha prodotto testo.',
      modelKey,
      runtimeLabel: ready.usedRuntime.label,
    });
    return;
  }

  post({
    type: 'done',
    requestId,
    text: attempt.text,
    modelKey,
    chunks: attempt.chunks,
    elapsedMs: attempt.elapsedMs,
    runtimeLabel: ready.usedRuntime.label,
    deviceUsed: ready.usedRuntime.device,
    dtypeUsed: ready.usedRuntime.dtype,
    fallbackUsed: ready.fallbackUsed,
  });
}
