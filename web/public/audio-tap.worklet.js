// Live words: hands the mic's raw samples to the page about every 100 ms (see src/features/audio/engine.ts tapLive). Its own file, served
// from this origin, because the app's Content-Security-Policy does not run scripts made from blobs.
class AlxTap extends AudioWorkletProcessor {
  constructor() { super(); this.b = []; this.n = 0; }
  process(inputs) {
    const c = inputs[0] && inputs[0][0];
    if (c) {
      this.b.push(c.slice());
      this.n += c.length;
      if (this.n >= sampleRate / 10) {
        const o = new Float32Array(this.n);
        let k = 0;
        for (const x of this.b) { o.set(x, k); k += x.length; }
        this.port.postMessage(o, [o.buffer]);
        this.b = []; this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('alx-tap', AlxTap);
