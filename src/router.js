/**
 * Scelta automatica del modello.
 *
 * Tutto avviene nel browser con regole leggibili: ogni segnale aggiunge (o
 * toglie) punti a un punteggio di difficolta. Sotto la soglia risponde il
 * modello Leggero, dalla soglia in su risponde il modello Potente.
 */

export const LARGE_THRESHOLD = 4;
export const MAX_SCORE = 10;

export const MODEL_LABELS = {
  small: 'Leggero',
  large: 'Potente',
};

const RE = {
  highTask:
    /\b(dimostra|dimostrare|dimostrazione|teorema|teoremi|derivata|derivate|integrale|integrali|equazione|equazioni|disequazione|disequazioni|algoritmo|algoritmi|complessita|debug|debuggare|ottimizza|ottimizzare|progetta|progettare|architettura|analizza|analizzare|analisi|confronta|confrontare|confronto|argomenta|argomentare|argomentativo|saggio|probabilita|statistica|geometria analitica|chimica organica|programmazione dinamica|ricorsione|ricorsivo)\b|pro e contro|vantaggi e svantaggi|causa ed effetto|implicazioni/g,
  mediumTask:
    /\b(spiega|spiegami|spiegare|spiegazione|perche|riassumi|riassumere|riassunto|correggi|correggere|risolvi|risolvere|calcola|calcolare|verifica|verificare|paragona|paragonare|elenca|elencare|struttura|tesina|relazione|tema|lettera formale|email formale|curriculum)\b|come funziona|differenza|differenze|mappa concettuale/g,
  depth:
    /\b(approfondi\w*|dettagliat\w*|accurat\w*|rigoros\w*|motiva|motivare|giustifica|giustificare)\b|passo a passo|passo per passo|in modo completo|tutti i passaggi|con ogni dettaglio|senza tralasciare/g,
  mathWords:
    /\b(equazione|equazioni|disequazione|disequazioni|derivata|derivate|integrale|integrali|teorema|probabilita|frazione|frazioni|percentuale|percentuali|radice quadrata|logaritmo|logaritmi|seno|coseno|tangente|ipotenusa|pitagora|area|volume|perimetro|geometria analitica|numeri complessi|limite|limiti)\b/g,
  mathPower: /\b[xXyYzZ]\s*[\^²]|[²³]|\bsqrt\b|√/,
  mathMultiDigit: /\b\d{2,}\s*[+\-*/×÷]\s*\d+|\b\d+\s*[+\-*/×÷]\s*\d{2,}/,
  mathChain: /(?:\d+\s*[+\-*/×÷]\s*){2,}\d+/,
  codeTask:
    /\b(scrivi|scrivere|crea|creare|implementa|implementare|sviluppa|generare|genera|correggi|correggere|controlla|controllare|debugga|debuggare|ottimizza|ottimizzare|rifattorizza)\b[^.?!\n]{0,55}\b(codice|programma|programmino|funzione|script|classe|algoritmo|query|componente|api|app|sito|pagina web|regex|espressione regolare|bot|gioco|calcolatrice)\b/,
  codeLanguage:
    /\b(scrivi|scrivere|crea|creare|implementa|genera|correggi|debugga|ottimizza)\b[^.?!\n]{0,35}\b(python|javascript|typescript|java|c\+\+|c#|php|sql|html|css|react|node(?:\.js)?|bash|kotlin|swift)\b/,
  codeBroken:
    /\b(debug|stack trace|traceback)\b|\b(codice|programma|funzione|script|python|javascript|java|query|sql)\b[^.?!\n]{0,40}\b(non funziona|errore|bug|eccezione|crash)\b|\b(non funziona|errore|bug)\b[^.?!\n]{0,25}\b(codice|programma|funzione|script)\b/,
  advancedTopic:
    /\b(relativita|meccanica quantistica|fisica quantistica|equazioni differenziali|genetica mendeliana|elettromagnetismo|entropia|termodinamica|equilibrio chimico|redox|calcolo combinatorio|numeri complessi)\b/g,
  longOutput:
    /\b\d{3,}\s+(parole|battute|caratteri)\b|\b(testo|tema|racconto|articolo|saggio|relazione|guida|capitolo)\s+(lungo|articolato|dettagliato)\b/,
  connectors:
    /\b(e poi|successivamente|inoltre|infine|tenendo conto|considerando|senza usare|vincol\w*|allo stesso tempo|contemporaneamente)\b/g,
  followUp:
    /^(continua|vai avanti|approfondisci|approfondisci pure|spiega meglio|puoi spiegare meglio|fammi un esempio|un esempio|e poi|perche|in che senso|come mai|davvero|in pratica|quindi)\b/,
  brevity:
    /\b(in poche parole|in una frase|in due parole|rispondi (?:in modo )?breve|brevemente|velocemente|senza spiegazioni|solo la risposta|solo il risultato)\b/,
};

function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function uniqueMatches(text, regex) {
  const found = text.match(regex) ?? [];
  return [...new Set(found.map((item) => item.trim()))];
}

function listTerms(terms, max = 2) {
  return terms.slice(0, max).join(', ');
}

function countWords(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function countListItems(text) {
  return text.split('\n').filter((line) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line)).length;
}

function lowerFirst(text) {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

function difficultyFor(score) {
  if (score >= 7) return { key: 'molto-impegnativa', label: 'Molto impegnativa' };
  if (score >= LARGE_THRESHOLD) return { key: 'impegnativa', label: 'Impegnativa' };
  if (score >= 2) return { key: 'media', label: 'Media' };
  return { key: 'facile', label: 'Facile' };
}

function buildSummary({ model, score, signals }) {
  const positive = signals.filter((signal) => signal.points > 0);
  if (model === 'large') {
    const reasons = positive
      .slice(0, 3)
      .map((signal) => lowerFirst(signal.label))
      .join('; ');
    return `Scelgo il modello Potente (punteggio ${score}/${MAX_SCORE}): ${reasons}.`;
  }
  if (positive.length === 0) {
    return 'Scelgo il modello Leggero: la richiesta è breve e non chiede ragionamenti complessi.';
  }
  const reasons = positive
    .slice(0, 3)
    .map((signal) => lowerFirst(signal.label))
    .join('; ');
  return `Scelgo il modello Leggero (punteggio ${score}/${MAX_SCORE}, sotto la soglia di ${LARGE_THRESHOLD}): ${reasons}.`;
}

/**
 * Analizza il testo e restituisce la scelta automatica, con il perche.
 *
 * @param {string} text
 * @param {{ lastModel?: 'small' | 'large' | null }} [context]
 */
export function classifyPrompt(text, context = {}) {
  const raw = String(text ?? '');
  const normalized = normalize(raw);
  const words = countWords(raw);

  if (!normalized) {
    return {
      model: 'small',
      score: 0,
      difficulty: difficultyFor(0),
      threshold: LARGE_THRESHOLD,
      maxScore: MAX_SCORE,
      signals: [],
      summary: 'Scrivi una richiesta per vedere quale modello sceglierei.',
    };
  }

  const signals = [];

  // 1. Lunghezza del testo.
  if (words >= 90) {
    signals.push({ id: 'length', label: `Testo molto lungo (${words} parole)`, points: 3 });
  } else if (words >= 45) {
    signals.push({ id: 'length', label: `Testo lungo (${words} parole)`, points: 2 });
  } else if (words >= 22) {
    signals.push({ id: 'length', label: `Richiesta di ${words} parole`, points: 1 });
  }

  // 2. Struttura: piu domande, elenchi, passaggi o vincoli.
  let structurePoints = 0;
  const questionMarks = (raw.match(/\?/g) ?? []).length;
  if (questionMarks >= 2) {
    structurePoints += 2;
    signals.push({ id: 'multi-question', label: `Più domande nella stessa richiesta (${questionMarks})`, points: 2 });
  }
  const listItems = countListItems(raw);
  if (listItems >= 3) {
    structurePoints += 2;
    signals.push({ id: 'list', label: `Elenco di ${listItems} punti da seguire`, points: 2 });
  }
  const connectors = uniqueMatches(normalized, RE.connectors);
  if (connectors.length > 0 && structurePoints < 3) {
    structurePoints += 1;
    signals.push({ id: 'steps', label: 'Più passaggi o vincoli da rispettare', points: 1 });
  }

  // 3. Verbi e parole che indicano un compito impegnativo.
  const highTerms = uniqueMatches(normalized, RE.highTask);
  const mediumTerms = uniqueMatches(normalized, RE.mediumTask);
  const codeMatched = RE.codeTask.test(normalized) || RE.codeLanguage.test(normalized) || RE.codeBroken.test(normalized);

  if (highTerms.length > 0) {
    signals.push({
      id: 'complex-task',
      label: `Richiede un ragionamento complesso (${listTerms(highTerms)})`,
      points: 4,
    });
  } else if (mediumTerms.length > 0 && !codeMatched) {
    signals.push({
      id: 'explain-task',
      label: `Chiede una spiegazione o un procedimento (${listTerms(mediumTerms)})`,
      points: 2,
    });
  }

  // 4. Richiesta esplicita di profondita.
  const depthTerms = uniqueMatches(normalized, RE.depth);
  if (depthTerms.length > 0) {
    signals.push({
      id: 'depth',
      label: `Chiede una risposta approfondita (${listTerms(depthTerms)})`,
      points: 3,
    });
  }

  // 5. Matematica, calcoli e notazione scientifica.
  const mathWords = uniqueMatches(normalized, RE.mathWords);
  const hasMathExpression =
    RE.mathPower.test(normalized) || RE.mathMultiDigit.test(normalized) || RE.mathChain.test(normalized);
  const mathMatched = mathWords.length > 0 || hasMathExpression;
  if (mathMatched) {
    signals.push({
      id: 'math',
      label: mathWords.length > 0
        ? `Contiene calcoli o notazione matematica (${listTerms(mathWords)})`
        : 'Contiene calcoli o notazione matematica',
      points: 4,
    });
  }

  // 6. Codice: scrivere, correggere o capire un programma richiede precisione.
  if (codeMatched) {
    signals.push({ id: 'code', label: 'Bisogna scrivere o correggere codice', points: 4 });
  }

  // 7. Argomenti di scuola superiore che di solito richiedono il modello grande.
  const advancedTerms = uniqueMatches(normalized, RE.advancedTopic);
  if (advancedTerms.length > 0 && highTerms.length === 0 && !mathMatched) {
    signals.push({
      id: 'advanced-topic',
      label: `Argomento avanzato (${listTerms(advancedTerms)})`,
      points: 4,
    });
  }

  // 8. Richiesta di un testo lungo.
  if (RE.longOutput.test(normalized)) {
    signals.push({ id: 'long-output', label: 'Chiede un testo lungo', points: 2 });
  }

  // 9. Seguito di una risposta del modello Potente.
  if (context.lastModel === 'large' && RE.followUp.test(normalized)) {
    signals.push({
      id: 'follow-up',
      label: 'È un seguito di una risposta del modello Potente',
      points: 4,
    });
  }

  // 10. Richiesta esplicita di brevita: toglie un punto, mai sotto zero.
  let rawScore = signals.reduce((total, signal) => total + signal.points, 0);
  if (RE.brevity.test(normalized) && rawScore > 0) {
    signals.push({ id: 'brevity', label: 'Hai chiesto una risposta breve', points: -1 });
    rawScore -= 1;
  }

  const score = Math.max(0, Math.min(MAX_SCORE, rawScore));
  const model = score >= LARGE_THRESHOLD ? 'large' : 'small';

  return {
    model,
    score,
    difficulty: difficultyFor(score),
    threshold: LARGE_THRESHOLD,
    maxScore: MAX_SCORE,
    signals,
    summary: buildSummary({ model, score, signals }),
  };
}

/**
 * Applica la modalita scelta dall'utente e i limiti del dispositivo.
 *
 * - mode "auto": usa la classificazione, ma se il dispositivo non ha WebGPU
 *   sceglie il Leggero anche per le domande difficili (il Potente su CPU e
 *   troppo pesante per la maggior parte dei telefoni).
 * - mode "small" / "large": forza il modello, ignorando la classificazione.
 *
 * @param {string} text
 * @param {{
 *   mode?: 'auto' | 'small' | 'large',
 *   lastModel?: 'small' | 'large' | null,
 *   largeAvailable?: boolean,
 * }} [options]
 */
export function decideRoute(text, options = {}) {
  const mode = options.mode === 'small' || options.mode === 'large' ? options.mode : 'auto';
  const lastModel = options.lastModel === 'large' ? 'large' : null;
  const largeAvailable = options.largeAvailable !== false;

  const auto = classifyPrompt(text, { lastModel });
  const base = {
    ...auto,
    autoModel: auto.model,
    autoScore: auto.score,
    autoDifficulty: auto.difficulty,
    autoSignals: auto.signals,
    autoSummary: auto.summary,
    mode,
    forced: false,
    fallback: null,
    requestedModel: auto.model,
  };

  if (mode === 'small' || mode === 'large') {
    const forcedName = MODEL_LABELS[mode];
    return {
      ...base,
      model: mode,
      requestedModel: mode,
      forced: true,
      summary: `Hai forzato il modello ${forcedName}. In automatico: ${lowerFirst(auto.summary)}`,
    };
  }

  if (auto.model === 'large' && !largeAvailable) {
    return {
      ...base,
      model: 'small',
      requestedModel: 'large',
      fallback: 'no-webgpu',
      summary:
        `La domanda richiederebbe il modello Potente (punteggio ${auto.score}/${MAX_SCORE}), ` +
        'ma questo browser non offre WebGPU. Uso il Leggero per evitare blocchi o tempi lunghissimi.',
    };
  }

  return { ...base, model: auto.model, requestedModel: auto.model };
}
