// Collects microphone sound into pieces of a tenth of a second.
class SwoopMic extends AudioWorkletProcessor {
  piece = new Float32Array(1600);
  at = 0;
  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const s of samples) {
      this.piece[this.at++] = s;
      if (this.at === this.piece.length) {
        this.port.postMessage(this.piece);
        this.piece = new Float32Array(1600);
        this.at = 0;
      }
    }
    return true;
  }
}
registerProcessor('swoop-mic', SwoopMic);
