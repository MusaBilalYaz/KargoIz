# Derleme bağlamı depo köküdür: docker compose build identity-service
# 1. aşama: platform paketi ve servis TypeScript'ten derlenir
FROM node:22-alpine AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/platform/package.json packages/platform/
COPY services/identity-service/package.json services/identity-service/
RUN npm ci -w @kargo/platform -w @kargo/identity-service --include-workspace-root --no-audit --no-fund
COPY packages/platform packages/platform
COPY services/identity-service services/identity-service
RUN npm run build -w @kargo/platform && npm run build -w @kargo/identity-service

# 2. aşama: yalnızca çalışma zamanı bağımlılıkları ve derlenmiş kod
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/platform/package.json packages/platform/
COPY services/identity-service/package.json services/identity-service/
RUN npm ci -w @kargo/platform -w @kargo/identity-service --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /repo/packages/platform/dist packages/platform/dist
COPY --from=build /repo/services/identity-service/dist services/identity-service/dist
# İzleme (OpenTelemetry) kütüphaneler yüklenmeden önce başlatılır; OTEL_EXPORTER_OTLP_ENDPOINT yoksa etkisizdir.
ENV NODE_OPTIONS="--require /repo/packages/platform/dist/observability/register.js"
USER node
WORKDIR /repo/services/identity-service
EXPOSE 3000
CMD ["node", "dist/main.js"]
