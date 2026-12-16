"""Optional CPU embeddings. Never downloads weights during request handling."""
import hashlib, urllib.request
from pathlib import Path
from .rulebook import CHUNKS

REV="75c43b069aac4d136ba6bc1122f995fedcfd2781"
ASSETS={"tokenizer.json":"48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26",
        "onnx/model_quantized.onnx":"15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc"}


def embedder(folder, download=False):
    from tokenizers import Tokenizer
    import numpy as np
    import onnxruntime as ort
    folder.mkdir(exist_ok=True,parents=True)
    for asset,sha in ASSETS.items():
        file=folder/Path(asset).name
        if not file.is_file():
            if not download:raise RuntimeError("Run tools.retrieval_p1 --cache first")
            with urllib.request.urlopen(f"https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/{REV}/{asset}", timeout=90) as response:
                data=response.read()
            if hashlib.sha256(data).hexdigest()!=sha:raise ValueError("Model checksum mismatch")
            file.write_bytes(data)
        if hashlib.sha256(file.read_bytes()).hexdigest()!=sha:raise ValueError("Unexpected model checksum")
    tokenizer=Tokenizer.from_file(str(folder/"tokenizer.json"))
    opt=ort.SessionOptions()
    opt.intra_op_num_threads=1
    opt.inter_op_num_threads=1
    session=ort.InferenceSession(str(folder/"model_quantized.onnx"),opt,providers=["CPUExecutionProvider"])
    def encode(text):
        enc=tokenizer.encode(text)
        inputs={"input_ids":enc.ids,"attention_mask":enc.attention_mask,"token_type_ids":enc.type_ids}
        v=session.run(None,{t.name:np.asarray([inputs[t.name]],dtype=np.int64) for t in session.get_inputs()})[0][0,0]
        return v / max(1e-12, np.linalg.norm(v))
    return encode


class DenseRuleIndex:
    def __init__(self,folder):
        self.encode=embedder(folder)
        self.docs={k:self.encode(" ".join(d[x] for x in ("title","terms","text"))) for k,d in CHUNKS.items()}

    def rank(self,q):
        v=self.encode("为这个句子生成表示以用于检索相关文章："+q)
        return sorted(({"id":k,"score":float(vec @ v)} for k,vec in self.docs.items()),
                      key=lambda h:(-h["score"],h["id"]))
