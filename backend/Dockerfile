FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build

WORKDIR /app/backend

COPY backend/package.json backend/package-lock.json ./
COPY shared /app/shared
RUN npm ci

COPY backend/tsconfig.json ./
COPY backend/scripts ./scripts
COPY backend/src ./src
RUN npm run build

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runtime

WORKDIR /app/backend
ENV NODE_ENV=production

COPY backend/package.json backend/package-lock.json ./
COPY shared /app/shared
RUN npm ci --omit=dev

COPY --from=build /app/backend/dist ./dist
COPY --from=build /app/backend/src/db/migrations ./dist/db/migrations

RUN addgroup -S ikuck && adduser -S -G ikuck ikuck \
  && chown -R ikuck:ikuck /app/backend /app/shared
USER ikuck

EXPOSE 3000

CMD ["node", "dist/server.js"]
