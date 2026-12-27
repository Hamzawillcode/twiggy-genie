"""Build and load the versioned offline catalog. No database or network access at query time."""
import hashlib
import json
import os
from pathlib import Path
import tempfile

import numpy as np

from rag.chunks import build_chunks

MODEL = "BAAI/bge-small-en-v1.5"
REVISION = "5c38ec7c405ec4b44b94cc5a9bb96e735b38267a"
COMPACT = os.getenv("RAG_ENGINE") == "int8"
if COMPACT:
    from rag.compact import Encoder, REVISION
    MODEL = "Xenova/bge-small-en-v1.5/int8"
ROOT = Path(".local/rag")
INDEX = ROOT / "index.npz"
FORMAT = 2
DIM = 384


def load_model():
    if COMPACT:
        return Encoder()
    from sentence_transformers import SentenceTransformer
    import torch
    torch.set_num_threads(min(4, os.cpu_count() or 1))
    return SentenceTransformer(MODEL, revision=REVISION, device="cpu",
                               local_files_only=os.getenv("RAG_DOWNLOAD") != "1")


def encode(model, texts):
    return model.encode(texts, normalize_embeddings=True, show_progress_bar=False,
                        batch_size=32, convert_to_numpy=True).astype(np.float32)


def validate(vectors, size):
    if (vectors.shape != (size, DIM) or vectors.dtype != np.float32 or
            not np.allclose(np.linalg.norm(vectors, axis=1), 1, atol=1e-4)):
        raise ValueError("Invalid embedding matrix")


def load(path=INDEX):
    with np.load(path, allow_pickle=False) as data:
        manifest = json.loads(data["manifest"].item())
        vectors = data["vectors"]
    if (manifest["format"], manifest["model"], manifest["revision"]) != (FORMAT, MODEL, REVISION):
        raise ValueError("Index version mismatch, rebuild the catalog")
    validate(vectors, len(manifest["texts"]))
    if hashlib.sha256(vectors.tobytes()).hexdigest() != manifest["vector_digest"]:
        raise ValueError("Vector checksum mismatch")
    return manifest, vectors


def build(catalog, path=INDEX, encoder=None):
    chunks = sorted(build_chunks(catalog["restaurants"], catalog["dishes"]), key=lambda c:c["id"])
    if not chunks:
        raise ValueError("Empty catalog")
    texts = sorted({c[k] for c in chunks for k in ("base", "text")})
    known = {}
    if path.exists():
        try:
            previous, matrix = load(path)
            known = dict(zip(previous["texts"], matrix, strict=True))
        except (OSError, ValueError, KeyError, EOFError):
            known = {}
    missing = [text for text in texts if text not in known]
    if missing:
        new = encoder(missing) if encoder else encode(load_model(), missing)
        validate(new, len(missing))
        known.update(zip(missing, new, strict=True))
    vectors = np.stack([known[t] for t in texts])
    # Merchant prose is untrusted metadata. Only reviewed dish glosses enter the encoder.
    restaurants = {row["id"]: {k:row[k] for k in ("name","city","cuisine","description","lat","lng","is_open","rating")}
                   for row in catalog["restaurants"]}
    digest = hashlib.sha256(json.dumps([restaurants, chunks], sort_keys=True).encode()).hexdigest()
    manifest = dict(format=FORMAT, model=MODEL, revision=REVISION, chunks=chunks, texts=texts, restaurants=restaurants,
                    catalog_digest=digest, vector_digest=hashlib.sha256(vectors.tobytes()).hexdigest())
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        tmp = Path(out.name)
        try:
            np.savez_compressed(out, manifest=json.dumps(manifest, ensure_ascii=True), vectors=vectors)
            out.flush()
            os.fsync(out.fileno())
        except BaseException:
            out.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        load(tmp)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    return dict(chunks=len(chunks), vectors=len(texts), dimensions=DIM,
                encoded=len(missing), reused=len(texts)-len(missing), catalog_digest=digest)


if __name__ == "__main__":
    import sys
    if "--seed" in sys.argv:
        source = {k:json.loads(Path("twiggy_genie_v1",k+".json").read_bytes()) for k in ("restaurants","dishes")}
    else:
        source = json.loads((ROOT/"catalog.json").read_text("utf-8"))
    print(json.dumps(build(source)))
