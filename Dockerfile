# CONTROL_VAS - imagem de producao para EasyPanel
FROM node:24-alpine

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080 \
    HTTPS=0 \
    DATA_DIR=/data

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js alarme.js ./
COPY public ./public

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 8080

CMD ["node", "server.js"]
