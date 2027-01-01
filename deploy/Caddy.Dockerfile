FROM node:24-alpine@sha256:50c8e8ca1d27439048670df5883f32d57cf81cff6233222c893fd0d9884cbd81 AS frontend-build

ARG VITE_GOOGLE_CLIENT_ID
ARG VITE_BUILD_ID=local
ENV VITE_GOOGLE_CLIENT_ID=${VITE_GOOGLE_CLIENT_ID}
ENV VITE_BUILD_ID=${VITE_BUILD_ID}

WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
COPY shared /shared
RUN npm ci

COPY frontend ./
RUN npm run build

FROM caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0

COPY deploy/Caddyfile /etc/caddy/Caddyfile
RUN APP_DOMAIN=:8080 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
COPY --from=frontend-build /app/dist /srv/frontend
