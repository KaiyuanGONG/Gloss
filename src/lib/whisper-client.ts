type Progress = { file?: string; progress?: number };
type State = {
  loading: (model: string) => void;
  progress: (event: Progress) => void;
  ready: (device: string) => void;
  error: (message: string) => void;
};
type Reply = Progress & { id: number; type: string; text?: string; totalMs?: number; device?: string; error?: string; retryInWasm?: boolean };
type Model = { name: string; mirror: string; offline: boolean; generation: number; ready: Promise<Worker> };

// ONNX reports backend failures separately from missing/private files and HTTP errors.
export function isGpuInitError(error: unknown) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  if (/failed to fetch|networkerror|network error|access to file|locate file|trying to load file|\bHTTP \d{3}\b/i.test(message)) return false;
  const sessionError = /no available backend|can't create a session|failed to create (an? )?(inference )?session|execution provider/i;
  const gpuError = /\bwebgpu\b|gpu ?adapter|gpu ?device|requestDevice|GPU(?:Validation|OutOfMemory|Internal)Error/i;
  return sessionError.test(message) || gpuError.test(message);
}

export function createWhisperClient(
  spawn: () => Worker,
  state: State,
  options?: { transcribeTimeoutMs?: number; loadTimeoutMs?: number },
) {
  const transcribeTimeoutMs = options?.transcribeTimeoutMs ?? 60_000;
  const loadTimeoutMs = options?.loadTimeoutMs ?? 300_000;
  let selected: Model | undefined;
  let worker: Worker | undefined;
  const wasmModels = new Set<string>();
  let sequence = 0;
  let privacy = false;
  let generation = 0;
  let queue = Promise.resolve();
  let waiting: { id: number; reply: (message: Reply) => void; reject: (error: Error) => void } | undefined;

  function enqueue<T>(run: () => Promise<T>) {
    const task = queue.then(run);
    queue = task.then(() => {}, () => {});
    return task;
  }

  function closeWorker() {
    worker?.terminate();
    worker = undefined;
  }

  function failed(model: Model, error: unknown) {
    if (selected !== model) return;
    selected = undefined;
    state.error(error instanceof Error ? error.message : String(error));
  }

  function openWorker(model: Model) {
    const instance = spawn();
    worker = instance;
    instance.onmessage = (event: MessageEvent<Reply>) => {
      if (worker === instance) waiting?.reply(event.data);
    };
    const crashed = (error: Error) => {
      if (worker !== instance) return;
      closeWorker();
      if (waiting) waiting.reject(error);
      else failed(model, error);
    };
    instance.onerror = (event) => crashed(new Error(event.message || "Local speech worker stopped"));
    instance.onmessageerror = () => crashed(new Error("Unreadable local speech worker response"));
    return instance;
  }

  function exchange(
    instance: Worker,
    request: Record<string, unknown>,
    model: Model,
    transfer: Transferable[] = [],
    timeoutMs = transcribeTimeoutMs,
  ) {
    const id = ++sequence;
    return new Promise<Reply>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        if (waiting?.id === id) waiting = undefined;
      };
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          cleanup();
          reject(new Error("Local speech worker timed out"));
        }, timeoutMs);
      }
      waiting = {
        id,
        reject(error) { cleanup(); reject(error); },
        reply(message) {
          if (message.id !== id) return;
          if (message.type === "progress") {
            if (selected === model) state.progress(message);
          } else if (message.type === "error") {
            cleanup();
            reject(Object.assign(new Error(message.error), { retryInWasm: message.retryInWasm === true }));
          } else {
            cleanup();
            resolve(message);
          }
        },
      };
      instance.postMessage({ ...request, id }, transfer);
    });
  }

  async function initialize(model: Model) {
    // Earlier segments finished before this point. Switching also releases their ONNX sessions.
    closeWorker();
    const key = JSON.stringify([model.name, model.mirror]);
    const load = async (wasmOnly: boolean) => {
      if (model.generation !== generation) throw new Error("隐私模式已开启。 / Privacy mode is on.");
      const instance = openWorker(model);
      const reply = await exchange(instance, { type: "load", model: model.name, mirror: model.mirror, offline: model.offline, wasmOnly }, model, [], loadTimeoutMs);
      if (selected === model) state.ready(reply.device ?? "");
      return instance;
    };
    try {
      return await load(wasmModels.has(key));
    } catch (error) {
      closeWorker();
      if (wasmModels.has(key) || !(error as { retryInWasm?: boolean })?.retryInWasm) throw error;
      // Transformers.js chains ONNX session creation in module scope. A rejected
      // WebGPU initialization requires a fresh worker for the WASM session.
      wasmModels.add(key);
      if (selected === model) state.loading(model.name);
      return load(true);
    }
  }

  function prepare(name: string, source?: string, offline = false): Model {
    offline ||= privacy;
    const mirror = (source?.trim() || "https://huggingface.co").replace(/\/+$/, "") + "/";
    if (selected?.name === name && selected.mirror === mirror && selected.offline === offline) return selected;
    const ready = enqueue(async () => {
      try {
        return await initialize(model);
      } catch (error) {
        closeWorker();
        failed(model, error);
        throw error;
      }
    });
    const model: Model = { name, mirror, offline, generation, ready };
    selected = model;
    state.loading(name);
    return model;
  }

  return {
    setPrivacy(enabled: boolean) {
      if (enabled === privacy) return;
      privacy = enabled;
      if (!enabled) return;
      // Cancel the current download and invalidate queued loads, including GPU retries.
      generation++;
      selected = undefined;
      closeWorker();
      waiting?.reject(new Error("隐私模式已开启。 / Privacy mode is on."));
    },
    async load(name: string, mirror?: string, offline = false) {
      await prepare(name, mirror, offline).ready;
      return { text: "", totalMs: 0 };
    },
    transcribe(name: string, mirror: string | undefined, audio: Float32Array<ArrayBuffer>, language?: string, offline = false) {
      const model = prepare(name, mirror, offline);
      return enqueue(async () => {
        const instance = await model.ready;
        if (instance !== worker) throw new Error("Local speech worker stopped");
        try {
          const reply = await exchange(instance, { type: "transcribe", audio, language }, model, [audio.buffer]);
          return { text: reply.text ?? "", totalMs: reply.totalMs ?? 0 };
        } catch (error) {
          closeWorker();
          failed(model, error);
          throw error;
        }
      });
    },
  };
}
