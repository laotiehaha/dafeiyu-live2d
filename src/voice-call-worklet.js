class PetCallCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.epoch = 0;
    this.offset = 0;
    this.frame = new Float32Array(2048);
    this.port.onmessage = ({ data }) => {
      this.epoch = data;
      this.offset = 0;
    };
  }

  process(inputs) {
    if (!this.epoch) return true;
    for (const sample of inputs[0]?.[0] || []) {
      this.frame[this.offset++] = sample;
      if (this.offset === this.frame.length) {
        this.port.postMessage({ epoch: this.epoch, pcm: this.frame.buffer }, [this.frame.buffer]);
        this.frame = new Float32Array(2048);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('pet-call-capture', PetCallCapture);
