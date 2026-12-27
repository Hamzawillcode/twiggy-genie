"""Memory-limited BGE deployment. Model downloads occur during the image build only."""
from pathlib import Path
import hashlib
import urllib.request

import numpy as np

REVISION = "ea104dacec62c0de699686887e3f920caeb4f3e3"
ROOT = Path(".local/int8")
VOCAB_SHA256 = "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66"
FILES = {
    "tokenizer.json": VOCAB_SHA256,
    "onnx/model_int8.onnx": "bf64d05457cb391fa88d045faf5927a15ea36d96228ddf23ea970087afdc1197",
}


def verify(download=False):
    for name, expected in FILES.items():
        file = ROOT / Path(name).name
        if download and not file.exists():
            url = f"https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/{REVISION}/{name}"
            with urllib.request.urlopen(url, timeout=120) as response:
                data = response.read(35000000)
            if hashlib.sha256(data).hexdigest() != expected:
                raise ValueError(f"Unexpected download: {name}")
            file.write_bytes(data)
        with file.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ValueError(f"Invalid file: {name}")


class Encoder:
    def __init__(self):
        import onnxruntime as ort
        from tokenizers import Tokenizer
        verify()
        self.tokenizer = Tokenizer.from_file(str(ROOT / "tokenizer.json"))
        self.tokenizer.enable_truncation(max_length=256)
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        options.enable_cpu_mem_arena = False
        self.session = ort.InferenceSession(str(ROOT / "model_int8.onnx"), options, providers=["CPUExecutionProvider"])

    def encode(self, texts, **kwargs):
        vectors = []
        for text in texts:
            tokens = self.tokenizer.encode(text)
            inputs = {"input_ids": tokens.ids, "attention_mask": tokens.attention_mask, "token_type_ids": tokens.type_ids}
            feeds = {i.name: np.asarray([inputs[i.name]], dtype=np.int64) for i in self.session.get_inputs()}
            cls = self.session.run(None, feeds)[0][0, 0]
            vectors.append(cls / np.linalg.norm(cls))
        return np.stack(vectors)


if __name__ == "__main__":
    ROOT.mkdir(exist_ok=True, parents=True)
    verify(download=True)
