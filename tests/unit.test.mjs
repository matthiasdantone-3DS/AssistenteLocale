import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyPrompt, decideRoute, LARGE_THRESHOLD, MAX_SCORE } from '../src/router.js';
import { renderMarkdown, escapeHtml } from '../src/markdown.js';
import { MODELS, getRuntimeConfig, formatSize } from '../src/models.js';
import { sanitizeState, loadState, saveState, clearState, STORAGE_KEY, MAX_MESSAGES } from '../src/storage.js';

/* ------------------------------ router ------------------------------ */

test('saluti e domande semplici scelgono il modello Leggero', () => {
  for (const prompt of [
    'Ciao! Presentati in due righe.',
    "Che cos'è la fotosintesi?",
    "Scrivi una poesia sull'autunno.",
    'Traduci in inglese: buongiorno.',
    'Perché il cielo è blu?',
    'Calcola 2+2.',
  ]) {
    const route = classifyPrompt(prompt);
    assert.equal(route.model, 'small', prompt);
    assert.ok(route.score < LARGE_THRESHOLD, prompt);
  }
});

test('richieste impegnative scelgono il modello Potente con il motivo giusto', () => {
  const cases = [
    ['Spiegami la fotosintesi in modo approfondito, con tutti i passaggi.', ['explain-task', 'depth']],
    ['Confronta mitosi e meiosi.', ['complex-task']],
    ['Risolvi x^2 - 5x + 6 = 0.', ['explain-task', 'math']],
    ['Quanto fa 17 × 23?', ['math']],
    ["Che cos'è la relatività ristretta?", ['advanced-topic']],
    ['Dimostra che la radice di 2 è irrazionale.', ['complex-task']],
    ['Scrivi una funzione Python che verifica se una parola è palindroma.', ['code']],
    ["Scrivi un tema argomentativo di 500 parole sull'intelligenza artificiale.", ['complex-task', 'long-output']],
    ['Ho un errore in questo codice JavaScript: non funziona.', ['code']],
  ];

  for (const [prompt, expectedIds] of cases) {
    const route = classifyPrompt(prompt);
    assert.equal(route.model, 'large', prompt);
    assert.ok(route.score >= LARGE_THRESHOLD && route.score <= MAX_SCORE, prompt);
    for (const id of expectedIds) {
      assert.ok(route.signals.some((signal) => signal.id === id), `${prompt} → ${id}`);
    }
    assert.match(route.summary, /modello Potente/);
  }
});

test('il codice non attiva anche il segnale generico "spiegazione o procedimento"', () => {
  const route = classifyPrompt('Scrivi una funzione Python che verifica se una parola è palindroma.');
  assert.deepEqual(route.signals.map((signal) => signal.id), ['code']);
});

test('la richiesta di brevità toglie un punto e non porta sotto zero', () => {
  const route = classifyPrompt('Spiegami in poche parole la fotosintesi.');
  assert.equal(route.model, 'small');
  assert.equal(route.score, 1);
  const brevity = route.signals.find((signal) => signal.id === 'brevity');
  assert.equal(brevity?.points, -1);

  const empty = classifyPrompt('   ');
  assert.equal(empty.model, 'small');
  assert.equal(empty.score, 0);
  assert.deepEqual(empty.signals, []);
});

test('un seguito di una risposta Potente resta Potente, un saluto no', () => {
  const followUp = classifyPrompt('Continua.', { lastModel: 'large' });
  assert.equal(followUp.model, 'large');
  assert.ok(followUp.signals.some((signal) => signal.id === 'follow-up'));

  const withoutContext = classifyPrompt('Continua.', { lastModel: 'small' });
  assert.equal(withoutContext.model, 'small');

  const greeting = classifyPrompt('Ciao', { lastModel: 'large' });
  assert.equal(greeting.model, 'small');
});

test('più domande ed elenchi aggiungono punti senza superare il massimo', () => {
  const questions = classifyPrompt('Chi era Dante? Quando è nato? Dove ha vissuto?');
  assert.ok(questions.signals.some((signal) => signal.id === 'multi-question'));

  const list = "Riassumi questi punti:\n- primo\n- secondo\n- terzo";
  assert.ok(classifyPrompt(list).signals.some((signal) => signal.id === 'list'));

  const huge = classifyPrompt(
    "Analizza, confronta e dimostra con un'equazione e una funzione Python passo a passo, " +
      'in modo approfondito e dettagliato, con tutti i passaggi. ' +
      'Spiega anche la relatività, la probabilità e la termodinamica. ' +
      'Scrivi almeno 500 parole. Rispondi a queste domande: perché? come? quando? ' +
      'Inoltre considera il contesto storico, filosofico e scientifico, senza tralasciare nulla. ' +
      Array.from({ length: 95 }, (_, index) => `parola${index}`).join(' '),
  );
  assert.equal(huge.score, MAX_SCORE);
  assert.equal(huge.model, 'large');
});

test('decideRoute rispetta la modalità forzata', () => {
  const forcedSmall = decideRoute('Confronta mitosi e meiosi.', { mode: 'small' });
  assert.equal(forcedSmall.model, 'small');
  assert.equal(forcedSmall.forced, true);
  assert.equal(forcedSmall.autoModel, 'large');
  assert.match(forcedSmall.summary, /Hai forzato il modello Leggero/);

  const forcedLarge = decideRoute('Ciao!', { mode: 'large', largeAvailable: false });
  assert.equal(forcedLarge.model, 'large');
  assert.equal(forcedLarge.forced, true);
  assert.match(forcedLarge.summary, /Hai forzato il modello Potente/);
});

test('senza WebGPU la modalità automatica ripiega sul Leggero e lo spiega', () => {
  const route = decideRoute('Confronta mitosi e meiosi.', { mode: 'auto', largeAvailable: false });
  assert.equal(route.model, 'small');
  assert.equal(route.autoModel, 'large');
  assert.equal(route.fallback, 'no-webgpu');
  assert.match(route.summary, /non offre WebGPU/);

  const easy = decideRoute('Ciao!', { mode: 'auto', largeAvailable: false });
  assert.equal(easy.model, 'small');
  assert.equal(easy.fallback, null);
});

/* ------------------------------ markdown ------------------------------ */

test('il markdown formatta senza interpretare HTML', () => {
  const html = renderMarkdown('Ciao **mondo**, ecco `codice` e una lista:\n\n- uno\n- due');
  assert.match(html, /<strong>mondo<\/strong>/);
  assert.match(html, /<code>codice<\/code>/);
  assert.match(html, /<ul>\n<li>uno<\/li>\n<li>due<\/li>\n<\/ul>/);
});

test('il markdown neutralizza script, immagini e link pericolosi', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)> <script>alert(2)</script> [clicca](javascript:alert(3))');
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<a '));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('[clicca](javascript:alert(3))'));
});

test('i blocchi di codice sono sicuri e restano visibili anche durante lo streaming', () => {
  const html = renderMarkdown('```python\nprint("<ciao>")\n```');
  assert.ok(html.includes('<pre><code class="language-python">print(&quot;&lt;ciao&gt;&quot;)</code></pre>'));

  const inline = renderMarkdown('Usa `**non grassetto**` qui');
  assert.ok(inline.includes('<code>**non grassetto**</code>'));
  assert.ok(!inline.includes('<strong>'));

  const unclosed = renderMarkdown('```js\nconst x = 1;');
  assert.ok(unclosed.includes('<pre><code class="language-js">const x = 1;</code></pre>'));
});

test('escapeHtml copre i caratteri speciali', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

/* ------------------------------ modelli ------------------------------ */

test('la configurazione di esecuzione sceglie WebGPU q4f16 oppure CPU uint8', () => {
  const smallGpu = getRuntimeConfig({ kind: 'webgpu', f16: true }, 'small');
  assert.equal(smallGpu.device, 'webgpu');
  assert.equal(smallGpu.dtype, 'q4f16');
  assert.equal(smallGpu.maxNewTokens, 384);
  assert.equal(smallGpu.approxMB, 495);

  const largeGpuNoF16 = getRuntimeConfig({ kind: 'webgpu', f16: false }, 'large');
  assert.equal(largeGpuNoF16.dtype, 'q4');
  assert.equal(largeGpuNoF16.approxMB, 1808);

  const smallCpu = getRuntimeConfig({ kind: 'wasm' }, 'small');
  assert.equal(smallCpu.device, 'wasm');
  assert.equal(smallCpu.dtype, 'uint8');
  assert.equal(smallCpu.maxNewTokens, 256);

  const largeCpu = getRuntimeConfig({ kind: 'wasm' }, 'large');
  assert.equal(largeCpu.maxNewTokens, 384);
  assert.equal(largeCpu.approxMB, 1580);
});

test('i due modelli sono Qwen2.5 Instruct pubblici e le dimensioni sono leggibili', () => {
  assert.equal(MODELS.small.repo, 'onnx-community/Qwen2.5-0.5B-Instruct');
  assert.equal(MODELS.large.repo, 'onnx-community/Qwen2.5-1.5B-Instruct');
  assert.equal(MODELS.small.license, 'Apache 2.0');
  assert.equal(MODELS.large.license, 'Apache 2.0');
  assert.equal(formatSize(495), '495 MB');
  assert.equal(formatSize(1233), '1,2 GB');
  assert.throws(() => getRuntimeConfig({ kind: 'wasm' }, 'inesistente'));
});

/* ------------------------------ storage ------------------------------ */

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test('sanitizeState scarta dati non validi e tiene solo le ultime 40 voci', () => {
  assert.deepEqual(sanitizeState(null), { messages: [], mode: 'auto' });
  assert.deepEqual(sanitizeState({ messages: 'rotto', mode: 'boh' }), { messages: [], mode: 'auto' });

  const mixed = sanitizeState({
    mode: 'large',
    messages: [
      { role: 'assistant', content: 'orfano' },
      { role: 'user', content: 'ciao', id: 'u1' },
      { role: 'assistant', content: 'risposta', model: 'large', mode: 'auto', score: 99, status: 'strano', signals: 'x' },
      { role: 'altro', content: 'ignorami' },
    ],
  });
  assert.equal(mixed.mode, 'large');
  assert.equal(mixed.messages.length, 2);
  assert.equal(mixed.messages[0].role, 'user');
  assert.equal(mixed.messages[1].score, 10);
  assert.equal(mixed.messages[1].status, 'done');
  assert.deepEqual(mixed.messages[1].signals, []);

  const many = [];
  for (let index = 0; index < 60; index += 1) {
    many.push({ id: `m${index}`, role: index % 2 === 0 ? 'user' : 'assistant', content: `testo ${index}` });
  }
  const trimmed = sanitizeState({ messages: many, mode: 'auto' });
  assert.ok(trimmed.messages.length <= MAX_MESSAGES);
  assert.equal(trimmed.messages[0].role, 'user');
  assert.equal(trimmed.messages.at(-1).content, 'testo 59');
});

test('loadState, saveState e clearState usano solo lo storage locale', () => {
  const storage = fakeStorage();
  assert.deepEqual(loadState(storage), { messages: [], mode: 'auto' });

  const state = {
    mode: 'small',
    messages: [
      { id: 'u1', role: 'user', content: 'Ciao', createdAt: 1 },
      { id: 'a1', role: 'assistant', content: 'Buongiorno', createdAt: 2, model: 'small', score: 1, status: 'done' },
    ],
  };
  assert.equal(saveState(state, storage), true);
  const raw = JSON.parse(storage.getItem(STORAGE_KEY));
  assert.equal(raw.mode, 'small');
  assert.equal(raw.messages.length, 2);

  const loaded = loadState(storage);
  assert.equal(loaded.mode, 'small');
  assert.equal(loaded.messages[1].content, 'Buongiorno');

  clearState(storage);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test('lo storage rotto o assente non blocca l app', () => {
  const broken = {
    getItem: () => '{non-json',
    setItem: () => {
      throw new Error('quota');
    },
    removeItem: () => {
      throw new Error('negato');
    },
  };
  assert.deepEqual(loadState(broken), { messages: [], mode: 'auto' });
  assert.equal(saveState({ messages: [], mode: 'auto' }, broken), false);
  assert.doesNotThrow(() => clearState(broken));
  assert.deepEqual(loadState(null), { messages: [], mode: 'auto' });
});
