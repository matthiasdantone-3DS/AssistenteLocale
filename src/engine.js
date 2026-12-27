/**
 * Ponte tra interfaccia e Web Worker.
 * Un solo worker alla volta: cambiare modello o fermare la risposta
 * ricrea il worker, così la memoria del modello precedente viene liberata.
 */
export class ChatEngine {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.worker = null;
    this.activeRequestId = null;
  }

  get busy() {
    return this.activeRequestId !== null;
  }

  _spawn() {
    if (this.worker) return;
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const data = event.data || {};
      if (!data.requestId || data.requestId !== this.activeRequestId) return;
      if (data.type === 'done' || data.type === 'error') {
        this.activeRequestId = null;
      }
      this.onEvent(data);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      const requestId = this.activeRequestId;
      this.stop();
      if (requestId) {
        this.onEvent({
          type: 'error',
          requestId,
          code: 'worker',
          detail: String(event.message || 'Il motore locale non si è avviato.'),
        });
      }
    };
    this.worker = worker;
  }

  /**
   * @param {{ requestId: string, modelKey: 'small'|'large', runtime: object, messages: Array, options: object }} request
   */
  generate(request) {
    try {
      this._spawn();
      this.activeRequestId = request.requestId;
      this.worker.postMessage({ ...request, type: 'generate' });
    } catch (error) {
      this.activeRequestId = null;
      queueMicrotask(() => {
        this.onEvent({
          type: 'error',
          requestId: request.requestId,
          code: 'worker',
          detail: String(error?.message || error),
        });
      });
    }
  }

  stop() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.activeRequestId = null;
  }
}
