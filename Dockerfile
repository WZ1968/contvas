# CONTROL_VAS - imagem de producao (app + PWA)
# Build:  docker compose build        ou  docker build -t control-vas-app .
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080 \
    HTTPS=0 \
    DATA_DIR=/data

# Dependencias de producao (sem devDeps)
COPY --from=deps /app/node_modules ./node_modules

# Codigo e frontend (PWA estatico servido pelo proprio Express)
COPY package.json package-lock.json ./
COPY server.js alarme.js ./
COPY public ./public

# Diretorio de dados persistentes (diario.json / historico.json) - volume
RUN mkdir -p /data && chown -R node:node /data
VOLUME ["/data"]

# Roda sem privilegios (nao precisa de root no container)
USER node

EXPOSE 8080

# Liveness: o endpoint /health responde 200 quando o servidor esta de pe
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/health >/dev/null 2>&1 || exit 1

CMD ["node", "server.js"]
