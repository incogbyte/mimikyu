FROM node:20-bookworm-slim

WORKDIR /app
ENV IMPER_CACHE_DIR=/home/node/.cache/impers/libcurl-impersonate
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev
COPY . .

USER node
RUN npm run setup
CMD ["node", "server.mjs"]
