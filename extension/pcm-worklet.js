// Resamples AudioContext float32 input (typically 48 kHz) into 16 kHz mono s16le 512-sample (1024-byte) frames.

class SarvagyanPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetRate = 16000;
    this.frameSamples = 512; // 32 ms at 16 kHz -> 1024 bytes (matches server SilenceGate & MAX_FRAME)
    this.out = new Int16Array(this.frameSamples);
    this.outIdx = 0;
    this.pos = 0;
    this.prevSample = 0;
    this.hasPrev = false;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    // Mix down multi-channel tab audio to mono
    const ch0 = input[0];
    const n = ch0.length;
    if (n === 0) return true;

    const chCount = input.length;
    const step = sampleRate / this.targetRate;

    while (this.pos < n) {
      const i0 = Math.floor(this.pos);
      const frac = this.pos - i0;

      let s0 = 0;
      let s1 = 0;
      if (i0 < 0) {
        s0 = this.prevSample;
      } else {
        for (let c = 0; c < chCount; c++) s0 += input[c][i0];
        s0 /= chCount;
      }

      const i1 = i0 + 1;
      if (i1 < n) {
        for (let c = 0; c < chCount; c++) s1 += input[c][i1];
        s1 /= chCount;
      } else {
        s1 = s0;
      }

      const sample = s0 + (s1 - s0) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      this.out[this.outIdx++] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);

      if (this.outIdx === this.frameSamples) {
        const copy = new Int16Array(this.out);
        this.port.postMessage(copy.buffer, [copy.buffer]);
        this.outIdx = 0;
      }

      this.pos += step;
    }

    let last = 0;
    for (let c = 0; c < chCount; c++) last += input[c][n - 1];
    this.prevSample = last / chCount;
    this.hasPrev = true;
    this.pos -= n;
    return true;
  }
}

registerProcessor("sarvagyan-pcm-processor", SarvagyanPcmProcessor);
