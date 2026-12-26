"""Synthesize UTF-8 text from stdin as a mono PCM WAV on stdout."""
import io
from pathlib import Path
import sys
import wave

data = Path(__file__).resolve().parents[1] / 'data'
sys.path.insert(0, str(data / 'voice-runtime'))

import numpy as np
import sherpa_onnx

model = data / 'kokoro-multi-lang-v1_1'
config = sherpa_onnx.OfflineTtsConfig(
    model=sherpa_onnx.OfflineTtsModelConfig(
        kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
            model=str(model / 'model.onnx'),
            voices=str(model / 'voices.bin'),
            tokens=str(model / 'tokens.txt'),
            data_dir=str(model / 'espeak-ng-data'),
            lexicon=','.join(str(model / name) for name in ('lexicon-us-en.txt', 'lexicon-zh.txt')),
        ),
        num_threads=2,
    ),
)
if not config.validate():
    raise RuntimeError('Invalid Kokoro model configuration')

tts = sherpa_onnx.OfflineTts(config)
audio = tts.generate(sys.stdin.buffer.read().decode('utf-8'), sid=17, speed=1.05)
samples = np.asarray(audio.samples)
if not samples.size:
    raise RuntimeError('Kokoro produced no audio')
pcm = (np.clip(samples, -1, 1) * 32767).astype('<i2')
output = io.BytesIO()
with wave.open(output, 'wb') as wav:
    wav.setparams((1, 2, audio.sample_rate, 0, 'NONE', 'not compressed'))
    wav.writeframes(pcm.tobytes())
sys.stdout.buffer.write(output.getbuffer())
