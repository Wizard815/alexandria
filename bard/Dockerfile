# Bard: Alexandria's music listener (a CLAP model on CPU). Optional: only the music tagger uses it.
#
#   docker compose --profile bard up -d bard
#
# Debian slim, not Alpine: onnxruntime-node ships glibc builds only.
# Models download on first use into /models (a volume, so they survive rebuilds).
ARG NODE_IMAGE=node:24-slim
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund \
 && rm -rf node_modules/onnxruntime-node/bin/napi-v*/linux/*/libonnxruntime_providers_cuda.so \
           node_modules/onnxruntime-node/bin/napi-v*/linux/*/libonnxruntime_providers_tensorrt.so \
           node_modules/onnxruntime-web
COPY src ./src
ENV BARD_PORT=8095 BARD_CACHE_DIR=/models NODE_ENV=production
RUN mkdir -p /models && chown node:node /models
VOLUME /models
USER node
EXPOSE 8095
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.BARD_PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/main.ts"]
