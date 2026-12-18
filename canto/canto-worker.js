/* Passarinhadas — Identificar pelo canto (beta): worker de inferência.
   Um worker só, ONNX Runtime Web (WASM, single-thread — o GitHub Pages não
   envia COOP/COEP para multithread), modelo BirdNET+ V3.0 Global 10K FP16
   BNL (Apache 2.0). Padrão adaptado da PWA oficial do BirdNET
   (birdnet-team/real-time-pwa, MIT, public/js/birdbox/ort-worker.js),
   sem BirdBox (AGPL) e sem geomodel.
   Mensagens:
     entra {type:'init', model:ArrayBuffer}
           {type:'run', id, audio:Float32Array}  janela de 3 s a 32 kHz
     sai   {type:'ready', ms} | {type:'result', id, ms, scores}
           {type:'error', id?, error} */

const ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/';
const INPUT = 'input';
const OUTPUT = 'predictions';

let ort = null;
let session = null;

async function init(model) {
  const t0 = performance.now();
  ort = await import(ORT_BASE + 'ort.wasm.min.mjs');
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  session = await ort.InferenceSession.create(new Uint8Array(model), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  return performance.now() - t0;
}

self.onmessage = async ({ data: msg }) => {
  try {
    if (msg.type === 'init') {
      const ms = await init(msg.model);
      self.postMessage({ type: 'ready', ms });
      return;
    }
    if (msg.type === 'run') {
      if (!session) throw new Error('modelo ainda não carregado');
      const t0 = performance.now();
      const input = new ort.Tensor('float32', msg.audio, [1, msg.audio.length]);
      const out = await session.run({ [INPUT]: input }, [OUTPUT]);
      const scores = Float32Array.from(out[OUTPUT].data);
      self.postMessage(
        { type: 'result', id: msg.id, ms: performance.now() - t0, scores },
        [scores.buffer]
      );
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, error: String((err && err.message) || err) });
  }
};
