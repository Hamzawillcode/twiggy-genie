FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv ca-certificates libgomp1 \
    && rm -rf /var/lib/apt/lists/* && python3 -m venv /opt/rag
ENV PATH="/opt/rag/bin:${PATH}" RAG_ENGINE=int8 PYTHONDONTWRITEBYTECODE=1
RUN pip install --no-cache-dir numpy==2.4.1 tokenizers==0.22.2 onnxruntime==1.24.4
COPY rag/compact.py ./rag/
RUN python -m rag.compact
COPY rag/index.py rag/chunks.py ./rag/
COPY twiggy_genie_v1/restaurants.json twiggy_genie_v1/dishes.json ./twiggy_genie_v1/
RUN python -m rag.index --seed && chown -R node:node /app/.local
COPY rag/lexical.py rag/retrieve.py rag/worker.py ./rag/
ENV HF_HUB_OFFLINE=1
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund
COPY src ./src
COPY web ./web
COPY db ./db
COPY scripts/migrate.ts ./scripts/migrate.ts
COPY scripts/gemini-http.py ./scripts/gemini-http.py
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3030
USER node
EXPOSE 3030
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/bin/sh", "-c", "node scripts/migrate.ts && exec node src/server.ts"]
