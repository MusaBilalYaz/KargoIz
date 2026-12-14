# Derleme bağlamı depo köküdür: docker compose build shipment-service
# 1. aşama: platform paketi ve servis TypeScript'ten derlenir
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform/package.json packages/platform/
COPY services/shipment-service/package.json services/shipment-service/
RUN npm ci -w @kargo/platform -w @kargo/shipment-service --include-workspace-root --no-audit --no-fund
COPY packages/platform packages/platform
COPY services/shipment-service services/shipment-service
RUN npm run build -w @kargo/platform && npm run build -w @kargo/shipment-service

# 2. aşama: yalnızca çalışma zamanı bağımlılıkları ve derlenmiş kod
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/platform/package.json packages/platform/
COPY services/shipment-service/package.json services/shipment-service/
RUN npm ci -w @kargo/platform -w @kargo/shipment-service --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /repo/packages/platform/dist packages/platform/dist
COPY --from=build /repo/services/shipment-service/dist services/shipment-service/dist
# İzleme (OpenTelemetry) kütüphaneler yüklenmeden önce başlatılır; OTEL_EXPORTER_OTLP_ENDPOINT yoksa etkisizdir.
ENV NODE_OPTIONS="--require /repo/packages/platform/dist/observability/register.js"
USER node
WORKDIR /repo/services/shipment-service
EXPOSE 3000
CMD ["node", "dist/main.js"]
