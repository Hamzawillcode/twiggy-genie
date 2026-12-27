FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv ca-certificates libgomp1 \
    && rm -rf /var/lib/apt/lists/* && python3 -m venv /opt/rag
ENV PATH="/opt/rag/bin:${PATH}" HF_HOME=/opt/models PYTHONDONTWRITEBYTECODE=1
COPY rag/requirements.txt ./rag/
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch==2.12.0 \
    && pip install --no-cache-dir -r rag/requirements.txt
COPY rag/index.py rag/chunks.py ./rag/
COPY twiggy_genie_v1/restaurants.json twiggy_genie_v1/dishes.json ./twiggy_genie_v1/
RUN RAG_DOWNLOAD=1 python -m rag.index --seed && chown -R node:node /opt/models /app/.local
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
CMD ["node","src/server.ts"]
