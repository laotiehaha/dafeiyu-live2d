"""Install the pinned BGE model, or serve local embeddings over stdin/stdout."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import urllib.request
from uuid import uuid4

REVISION = "75c43b069aac4d136ba6bc1122f995fedcfd2781"
MODEL_BASE = f"https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/{REVISION}/"
QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："


def load_encoder(directory):
    sys.path.insert(0, str(directory / "runtime"))
    sys.path.append(str(directory.parent / "voice-runtime"))
    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=256)
    tokenizer.enable_padding()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(directory / "model_int8.onnx"), options, providers=["CPUExecutionProvider"])
    input_names = {item.name for item in session.get_inputs()}

    def encode(texts, query=False):
        batch = tokenizer.encode_batch([(QUERY_PREFIX + text) if query else text for text in texts])
        inputs = {
            "input_ids": np.array([item.ids for item in batch], dtype=np.int64),
            "attention_mask": np.array([item.attention_mask for item in batch], dtype=np.int64),
            "token_type_ids": np.array([item.type_ids for item in batch], dtype=np.int64),
        }
        hidden = session.run(["last_hidden_state"], {key: value for key, value in inputs.items() if key in input_names})[0]
        cls = hidden[:, 0, :]
        vectors = cls / np.maximum(np.linalg.norm(cls, axis=1, keepdims=True), 1e-12)
        if vectors.shape != (len(texts), 512) or not np.isfinite(vectors).all():
            raise ValueError("Unexpected embedding shape")
        return vectors.tolist()

    return encode


def install(directory):
    assets = (directory / "tokenizer.json", directory / "model_int8.onnx")
    if (directory / "ready-v1").is_file() and all(asset.is_file() for asset in assets) and all(
        (directory / "runtime" / name).is_dir() for name in ("onnxruntime", "tokenizers")
    ):
        return
    directory.mkdir(parents=True, exist_ok=True)
    for remote, local, minimum in (
        ("tokenizer.json", "tokenizer.json", 100_000),
        ("onnx/model_int8.onnx", "model_int8.onnx", 20_000_000),
    ):
        if (directory / local).is_file() and (directory / local).stat().st_size >= minimum:
            continue
        url = MODEL_BASE + remote + "?download=true&setup=" + uuid4().hex
        temp = directory / (local + ".download")
        with urllib.request.urlopen(url, timeout=35) as response, temp.open("wb") as output:
            shutil.copyfileobj(response, output)
        if temp.stat().st_size < minimum:
            raise ValueError(f"Incomplete model asset: {local}")
        temp.replace(directory / local)
    packages = ["onnxruntime==1.23.2", "tokenizers==0.22.1"]
    if not (directory.parent / "voice-runtime" / "numpy").is_dir():
        packages.append("numpy>=1.26")
    subprocess.run([
        sys.executable, "-m", "pip", "--isolated", "install", "--only-binary=:all:",
        "--disable-pip-version-check", "--no-deps", "--upgrade", "--target", str(directory / "runtime"),
        "--index-url", "https://pypi.org/simple", *packages,
    ], check=True, timeout=450)
    load_encoder(directory)(["测试本地记忆"])
    (directory / "ready-v1").write_text(REVISION, encoding="ascii")


def serve(directory):
    encode = load_encoder(directory)
    print('{"ready":true}', flush=True)
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        job = json.loads(line)
        try:
            texts = job["texts"]
            if not 0 < len(texts) <= 8 or not all(isinstance(text, str) and 0 < len(text) <= 2000 for text in texts):
                raise ValueError("Invalid embedding batch")
            result = {"id": job["id"], "vectors": encode(texts, job.get("query") is True)}
        except Exception:
            result = {"id": job["id"], "error": "Embedding failed"}
        print(json.dumps(result, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    action, directory = sys.argv[1:]
    if action == "install":
        install(Path(directory))
    elif action == "serve":
        serve(Path(directory))
    else:
        raise ValueError("Unknown embedding action")
