# Derleme bağlamı depo köküdür: docker compose build web
# 1. aşama: React uygulaması statik dosyalara derlenir
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json ./
COPY web/package.json web/
RUN npm ci -w @kargo/web --no-audit --no-fund
COPY web web
# DEMO ARACI: hızlı giriş butonları. Bu değer false ise düğmeler ve şifreler pakete girmez (Compose varsayılanı true).
ARG VITE_DEV_QUICK_LOGIN=false
ARG VITE_DEV_ADMIN_EMAIL=
ARG VITE_DEV_ADMIN_PASSWORD=
ENV VITE_DEV_QUICK_LOGIN=$VITE_DEV_QUICK_LOGIN VITE_DEV_ADMIN_EMAIL=$VITE_DEV_ADMIN_EMAIL VITE_DEV_ADMIN_PASSWORD=$VITE_DEV_ADMIN_PASSWORD
RUN npm run build -w @kargo/web

# 2. aşama: nginx statik dosyaları sunar, /api isteklerini Gateway'e iletir
FROM nginx:1.27-alpine
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1/healthz || exit 1
