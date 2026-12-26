"""Segment an in-memory microphone stream into utterances with local Silero VAD."""
import base64
from collections import deque
import json
from pathlib import Path
import struct
import sys

data = Path(__file__).resolve().parents[1] / 'data'
sys.path.insert(0, str(data / 'voice-runtime'))

import numpy as np
import sherpa_onnx


def emit(kind, **fields):
    print(json.dumps({'type': kind, **fields}, separators=(',', ':')), flush=True)


def main():
    config = sherpa_onnx.VadModelConfig()
    config.sample_rate = 16000
    config.num_threads = 1
    config.silero_vad.model = str(data / 'voice-model' / 'silero_vad.onnx')
    config.silero_vad.threshold = 0.55
    config.silero_vad.min_speech_duration = 0.24
    config.silero_vad.min_silence_duration = 0.42
    config.silero_vad.max_speech_duration = 18.0
    detector = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=25)
    stream = sys.stdin.buffer
    epoch, started, sealed = 0, False, True
    speaking_frames = 0
    quiet_frames, paused = 0, False
    history = deque(maxlen=192)  # 24.576 s, enough for the utterance and its lead-in.
    received = 0
    emit('ready')
    while command := stream.read(1):
        if command == b'R':
            raw = stream.read(4)
            if len(raw) != 4:
                break
            epoch = struct.unpack('<I', raw)[0]
            detector.reset()
            started, sealed, speaking_frames = False, False, 0
            quiet_frames, paused = 0, False
            history.clear()
            received = 0
            continue
        if command != b'F':
            raise ValueError('Invalid VAD frame type')
        raw = stream.read(8192)
        if len(raw) != 8192:
            break
        if sealed:
            continue
        samples = np.frombuffer(raw, dtype='<f4')
        history.append(raw)
        received += len(samples)
        for offset in range(0, len(samples), 512):
            block = samples[offset:offset + 512]
            detector.accept_waveform(block)
            # VAD 在判停窗口（min_silence_duration）内仍然报「有语音」，
            # 所以短停顿要单独看能量：说话中掉到静音 0.20 秒就发一次 pause，
            # 让外壳先把「暂定」气泡留住，别急着当成说完。
            energy = float(np.sqrt(np.mean(np.square(block.astype(np.float64)))))
            if started and energy < 0.008:
                quiet_frames += 1
                if not paused and quiet_frames * 512 >= int(0.20 * config.sample_rate):
                    paused = True
                    emit('pause', epoch=epoch)
            else:
                quiet_frames, paused = 0, False
            if detector.is_speech_detected():
                speaking_frames += 1
                if not started:
                    emit('speech', epoch=epoch)
                    started = True
                if speaking_frames * 512 >= 22 * config.sample_rate:
                    detector.flush()
            if not detector.empty():
                front = detector.front
                segment = np.asarray(front.samples, dtype='<f4').tobytes()
                # Keep audio just before the VAD boundary: a quiet initial
                # syllable may not have crossed the speech threshold yet.
                recent = b''.join(history)
                cut = (front.start - (received - len(recent) // 4)) * 4
                if 0 < cut <= len(recent):
                    segment = recent[max(0, cut - 8000 * 4):cut] + segment
                detector.pop()
                # Include trailing quiet blocks and the unconsumed part of this 128 ms input frame.
                tail_ms = (quiet_frames * 512 + len(samples) - offset - 512) * 1000 // config.sample_rate
                emit('segment', epoch=epoch, tailMs=tail_ms, pcm=base64.b64encode(segment).decode('ascii'))
                detector.reset()
                history.clear()
                received = 0
                started, speaking_frames = False, 0
                quiet_frames, paused = 0, False
                break


if __name__ == '__main__':
    main()
