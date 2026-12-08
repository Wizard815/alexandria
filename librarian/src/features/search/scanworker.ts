// The vector scan on a worker thread (see scanBestAsync in vectorstore.ts): it reads the shared buffers the main
// thread packed, so a big world's search does not stall other requests.
import { parentPort } from 'node:worker_threads';
import { scanArrays } from './vectorstore.ts';

parentPort?.on('message', (m: { id: number; mat: Float32Array; rowPage: Int32Array; n: number; dim: number; nPages: number; qv: Float32Array; min: number }) => {
  try {
    // scanArrays makes these results fresh (plain ArrayBuffers, not the shared input), so they can be handed over.
    const { bestSim, bestRow } = scanArrays(m.mat, m.rowPage, m.n, m.dim, m.nPages, m.qv, m.min);
    parentPort!.postMessage({ id: m.id, bestSim, bestRow }, [bestSim.buffer as ArrayBuffer, bestRow.buffer as ArrayBuffer]);
  } catch (e: any) {
    parentPort!.postMessage({ id: m.id, err: String(e?.message ?? e) });
  }
});
