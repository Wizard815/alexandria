// A worker thread of the built-in runner: builds the model over the weights the runner shares (a SharedArrayBuffer, so
// several threads hold one copy) and scores token windows.
// Messages in: { id, windows: number[][] } (each with <s> and </s>). Out: { id, probs: Record<label, prob>[] } or
// { id, error }. The first message out is { ready: true, labels } or { error }.
import { parentPort, workerData } from 'node:worker_threads';
import { BertClassifier, readSafetensors } from './bert.ts';

let model: BertClassifier;
try {
  model = new BertClassifier(workerData.config, readSafetensors(new Uint8Array(workerData.weights as SharedArrayBuffer)));
  parentPort!.postMessage({ ready: true, labels: model.labels });
} catch (e) {
  parentPort!.postMessage({ error: (e as Error).message });
}

parentPort!.on('message', (m: { id: number; windows: number[][] }) => {
  try {
    const probs = m.windows.map((w) => { const p = model.classify(w); return Object.fromEntries(model.labels.map((l, i) => [l, p[i]])); });
    parentPort!.postMessage({ id: m.id, probs });
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: (e as Error).message });
  }
});
