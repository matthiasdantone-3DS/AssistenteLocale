/**
 * I due modelli locali e la configurazione di esecuzione.
 *
 * I pesi non sono nel repository: vengono scaricati la prima volta dal
 * browser e salvati nella sua cache. Non servono chiavi o account.
 */

export const TRANSFORMERS_VERSION = '4.3.2';
export const TRANSFORMERS_CDN = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}`;

export const MODELS = {
  small: {
    key: 'small',
    name: 'Leggero',
    modelName: 'Qwen2.5 0.5B Instruct',
    shortName: 'Qwen2.5 · 0,5B',
    repo: 'onnx-community/Qwen2.5-0.5B-Instruct',
    params: '0,5 miliardi di parametri',
    license: 'Apache 2.0',
    tagline: 'Veloce e leggero',
    description: 'Per saluti, domande semplici, traduzioni brevi e risposte rapide.',
    maxNewTokens: { webgpu: 384, wasm: 256 },
    sizeMB: { webgpuF16: 495, webgpuQ4: 798, wasm: 524 },
  },
  large: {
    key: 'large',
    name: 'Potente',
    modelName: 'Qwen2.5 1.5B Instruct',
    shortName: 'Qwen2.5 · 1,5B',
    repo: 'onnx-community/Qwen2.5-1.5B-Instruct',
    params: '1,5 miliardi di parametri',
    license: 'Apache 2.0',
    tagline: 'Ragiona di più',
    description: 'Per problemi in più passaggi, matematica, codice e testi lunghi.',
    maxNewTokens: { webgpu: 768, wasm: 384 },
    sizeMB: { webgpuF16: 1233, webgpuQ4: 1808, wasm: 1580 },
  },
};

export const GENERATION_SETTINGS = {
  temperature: 0.6,
  topP: 0.9,
  repetitionPenalty: 1.08,
};

export const SYSTEM_PROMPT =
  'Sei un assistente personale italiano. Rispondi sempre in italiano, con chiarezza e precisione. ' +
  'Se non sai qualcosa, dillo apertamente: non inventare fatti o fonti. ' +
  'Usa elenchi o passaggi numerati solo quando aiutano a capire.';

/**
 * Controlla se il browser offre WebGPU e la precisione half (shader-f16).
 * Non espone dati del dispositivo: restituisce solo ciò che serve all'app.
 */
export async function detectDevice() {
  const fallback = { kind: 'wasm', hasWebGPU: false, f16: false };
  if (typeof navigator === 'undefined' || !navigator.gpu) return fallback;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return fallback;
    const f16 = Boolean(adapter.features?.has?.('shader-f16'));
    return { kind: 'webgpu', hasWebGPU: true, f16 };
  } catch {
    return fallback;
  }
}

/**
 * Sceglie dispositivo e quantizzazione per un modello.
 * WebGPU usa q4f16 (o q4 se manca shader-f16); la CPU usa uint8.
 */
export function getRuntimeConfig(device, modelKey) {
  const spec = MODELS[modelKey];
  if (!spec) throw new Error(`Modello sconosciuto: ${modelKey}`);

  if (device?.kind === 'webgpu') {
    const useF16 = device.f16 !== false;
    return {
      device: 'webgpu',
      dtype: useF16 ? 'q4f16' : 'q4',
      approxMB: useF16 ? spec.sizeMB.webgpuF16 : spec.sizeMB.webgpuQ4,
      maxNewTokens: spec.maxNewTokens.webgpu,
      label: 'WebGPU',
    };
  }

  return {
    device: 'wasm',
    dtype: 'uint8',
    approxMB: spec.sizeMB.wasm,
    maxNewTokens: spec.maxNewTokens.wasm,
    label: 'CPU (WASM)',
  };
}

export function formatSize(mb) {
  if (mb >= 1000) {
    return `${(mb / 1000).toFixed(1).replace('.', ',')} GB`;
  }
  return `${Math.round(mb)} MB`;
}

export function modelPageUrl(modelKey) {
  return `https://huggingface.co/${MODELS[modelKey].repo}`;
}
