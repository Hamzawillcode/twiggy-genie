"""One offline CPU model per Node process. Newline-delimited JSON over private pipes."""
import json
import sys
from rag.index import encode, load_model
from rag.retrieve import Retriever


def emit(value):
    print(json.dumps(value, allow_nan=False), flush=True)


def main():
    search = Retriever()
    model = load_model()
    encode(model, ["warm up"])
    emit({"ready": True, "catalog": search.digest, "locations": search.locations})
    for line in sys.stdin:
        request_id = None
        try:
            body = json.loads(line)
            request_id = body["id"]
            query = body["query"]
            if not isinstance(query, str) or not 1 <= len(query) <= 160:
                raise ValueError("Invalid query")
            vector = encode(model, [query])[0]
            if "ids" in body:
                emit({"id":request_id, "ranked":search.rerank(query, vector, body["ids"])})
            else:
                emit({"id":request_id, "hits":search.search(query, vector, body["profile"])})
        except (ValueError, TypeError, KeyError):
            emit({"id":request_id, "hits":[]})


if __name__ == "__main__":
    main()
