"""Decode 16 kHz mono float32 audio (or WAV via --file) with a local sherpa-onnx model.

引擎（--engine）：
  sensevoice  默认。FunASR 家族的 SenseVoice 整句解码，模型 model.int8.onnx/model.onnx + tokens.txt。
  paraformer  整句 Paraformer，模型 model.onnx/model.int8.onnx + tokens.txt（需自备模型目录）。

运行时是 sherpa-onnx（纯 ONNX），不是 FunASR 工具箱；SenseVoice 只是 FunASR 家族的模型。
"""
import argparse
import base64
import json
from pathlib import Path
import struct
import sys
import time

started = time.perf_counter()

ROOT = Path(__file__).resolve().parents[1]
data = ROOT / 'data'
sys.path.insert(0, str(data / 'voice-runtime'))

import numpy as np
import sherpa_onnx

LABELS = {'sensevoice': 'sherpa-onnx SenseVoice', 'paraformer': 'sherpa-onnx Paraformer'}


def pick_model(directory):
    directory = Path(directory)
    for name in ('model.int8.onnx', 'model.onnx'):
        candidate = directory / name
        if candidate.exists():
            return candidate
    raise SystemExit(f'模型目录缺少 model.onnx/model.int8.onnx：{directory}')


def build(engine, model_dir, threads):
    if engine == 'paraformer' and not model_dir:
        raise SystemExit('请为 Paraformer 指定模型目录。')
    directory = Path(model_dir) if model_dir else data / 'voice-model'
    model = pick_model(directory)
    tokens = directory / 'tokens.txt'
    if not tokens.exists():
        raise SystemExit(f'模型目录缺少 tokens.txt：{directory}')
    if engine == 'sensevoice':
        return sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=str(model), tokens=str(tokens), num_threads=threads,
            language='auto', use_itn=True,
        )
    if engine == 'paraformer':
        return sherpa_onnx.OfflineRecognizer.from_paraformer(
            paraformer=str(model), tokens=str(tokens), num_threads=threads,
            sample_rate=16000, feature_dim=80, decoding_method='greedy_search',
        )
    raise SystemExit(f'未知本地识别引擎：{engine}')


def build_stream(model_dir, threads):
    directory = Path(model_dir) if model_dir else data / 'voice-model-stream' / 'sherpa-onnx-streaming-zipformer-small-ctc-zh-int8-2025-04-01'
    model = pick_model(directory)
    tokens = directory / 'tokens.txt'
    if not tokens.exists():
        raise SystemExit(f'流式模型目录缺少 tokens.txt：{directory}')
    return sherpa_onnx.OnlineRecognizer.from_zipformer2_ctc(
        model=str(model), tokens=str(tokens), num_threads=threads,
        decoding_method='greedy_search', provider='cpu',
    )


def serve_stream(recognizer, label):
    """边收边出暂定文字：只用于气泡，最终文本仍由整句模型给出。"""
    stream = recognizer.create_stream()
    last = ''
    print(json.dumps({'type': 'ready', 'engine': label, 'stream': True,
                      'loadMs': round((time.perf_counter() - started) * 1000)}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        kind = message.get('type')
        if kind == 'reset':
            stream = recognizer.create_stream()
            last = ''
            continue
        if kind == 'chunk':
            try:
                samples = np.frombuffer(base64.b64decode(message.get('pcm') or ''), dtype='<f4')
            except Exception:
                continue
            if samples.size == 0:
                continue
            stream.accept_waveform(16000, samples)
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            text = recognizer.get_result(stream).strip()
            if text != last:
                last = text
                print(json.dumps({'type': 'partial', 'text': text}, ensure_ascii=False), flush=True)
            continue
        if kind == 'end':
            while recognizer.is_ready(stream):
                recognizer.decode_stream(stream)
            text = recognizer.get_result(stream).strip()
            print(json.dumps({'type': 'final', 'text': text}, ensure_ascii=False), flush=True)
            stream = recognizer.create_stream()
            last = ''
            continue


parser = argparse.ArgumentParser(add_help=False)
parser.add_argument('--serve', action='store_true')
parser.add_argument('--stream', action='store_true')
parser.add_argument('--engine', default='sensevoice')
parser.add_argument('--model-dir', default='')
parser.add_argument('--stream-model-dir', default='')
parser.add_argument('--threads', type=int, default=2)
parser.add_argument('--file', default='')
args, _unknown = parser.parse_known_args()

if args.stream:
    online = build_stream(args.stream_model_dir, args.threads)
    serve_stream(online, 'sherpa-onnx 流式 Zipformer（暂定）')
    raise SystemExit(0)

recognizer = build(args.engine, args.model_dir, args.threads)
label = LABELS.get(args.engine, args.engine)


def transcribe(pcm):
    stream = recognizer.create_stream()
    stream.accept_waveform(16000, np.frombuffer(pcm, dtype='<f4'))
    recognizer.decode_stream(stream)
    return stream.result.text


def serve():
    stream = sys.stdin.buffer
    print(json.dumps({'type': 'ready', 'engine': label,
                      'loadMs': round((time.perf_counter() - started) * 1000)}), flush=True)
    while header := stream.read(8):
        if len(header) != 8:
            break
        request, size = struct.unpack('<II', header)
        if size < 512 or size > 5_000_000 or size % 4:
            raise ValueError(f'Invalid {label} frame size')
        pcm = stream.read(size)
        if len(pcm) != size:
            break
        before = time.perf_counter()
        try:
            text = transcribe(pcm)
        except Exception:
            print(json.dumps({'type': 'error', 'id': request}), flush=True)
        else:
            print(json.dumps({'type': 'result', 'id': request, 'text': text,
                              'decodeMs': round((time.perf_counter() - before) * 1000)}), flush=True)


if args.serve:
    serve()
elif args.file:
    import wave
    with wave.open(args.file, 'rb') as wav:
        assert wav.getframerate() == 16000 and wav.getnchannels() == 1, '需要 16 kHz 单声道 WAV'
        pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype('<f4') / 32768.0
    print(json.dumps({'engine': label, 'text': transcribe(pcm.tobytes())}, ensure_ascii=False))
else:
    print(json.dumps({'text': transcribe(sys.stdin.buffer.read())}))
