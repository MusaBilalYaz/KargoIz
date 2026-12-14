# Derleme bağlamı depo köküdür: docker compose build live-location-service
# 1. aşama: platform paketi ve servis TypeScript'ten derlenir
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform/package.json packages/platform/
COPY services/live-location-service/package.json services/live-location-service/
RUN npm ci -w @kargo/platform -w @kargo/live-location-service --include-workspace-root --no-audit --no-fund
COPY packages/platform packages/platform
COPY services/live-location-service services/live-location-service
RUN npm run build -w @kargo/platform && npm run build -w @kargo/live-location-service

# 2. aşama: yalnızca çalışma zamanı bağımlılıkları ve derlenmiş kod
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/platform/package.json packages/platform/
COPY services/live-location-service/package.json services/live-location-service/
RUN npm ci -w @kargo/platform -w @kargo/live-location-service --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /repo/packages/platform/dist packages/platform/dist
COPY --from=build /repo/services/live-location-service/dist services/live-location-service/dist
# İzleme (OpenTelemetry) kütüphaneler yüklenmeden önce başlatılır; OTEL_EXPORTER_OTLP_ENDPOINT yoksa etkisizdir.
ENV NODE_OPTIONS="--require /repo/packages/platform/dist/observability/register.js"
USER node
WORKDIR /repo/services/live-location-service
EXPOSE 3000
CMD ["node", "dist/main.js"]
