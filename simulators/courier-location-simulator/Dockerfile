# Derleme bağlamı depo köküdür: docker compose build courier-simulator
# 1. aşama: platform paketi ve servis TypeScript'ten derlenir
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform/package.json packages/platform/
COPY simulators/courier-location-simulator/package.json simulators/courier-location-simulator/
RUN npm ci -w @kargo/platform -w @kargo/courier-simulator --include-workspace-root --no-audit --no-fund
COPY packages/platform packages/platform
COPY simulators/courier-location-simulator simulators/courier-location-simulator
RUN npm run build -w @kargo/platform && npm run build -w @kargo/courier-simulator

# 2. aşama: yalnızca çalışma zamanı bağımlılıkları ve derlenmiş kod
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/platform/package.json packages/platform/
COPY simulators/courier-location-simulator/package.json simulators/courier-location-simulator/
RUN npm ci -w @kargo/platform -w @kargo/courier-simulator --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /repo/packages/platform/dist packages/platform/dist
COPY --from=build /repo/simulators/courier-location-simulator/dist simulators/courier-location-simulator/dist
# İzleme (OpenTelemetry) kütüphaneler yüklenmeden önce başlatılır; OTEL_EXPORTER_OTLP_ENDPOINT yoksa etkisizdir.
ENV NODE_OPTIONS="--require /repo/packages/platform/dist/observability/register.js"
USER node
WORKDIR /repo/simulators/courier-location-simulator
CMD ["node", "dist/main.js"]
