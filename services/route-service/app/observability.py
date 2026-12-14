"""Metrikler (Prometheus) ve dağıtık izleme (OpenTelemetry). Node servisleriyle aynı metrik adlarını kullanır,
böylece Grafana panoları tüm servisleri aynı sorgularla gösterir."""
import os
import time

from fastapi import FastAPI, Request, Response
from prometheus_client import CONTENT_TYPE_LATEST, Histogram, generate_latest

REQUEST_DURATION = Histogram(
    "http_request_duration_seconds",
    "HTTP isteklerinin süresi (saniye)",
    ["method", "route", "status"],
    buckets=[0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
)

_UNTRACKED = ("/health", "/metrics")


def setup_metrics(app: FastAPI) -> None:
    @app.middleware("http")
    async def measure(request: Request, call_next):  # noqa: ANN202
        if request.url.path.startswith(_UNTRACKED):
            return await call_next(request)
        started = time.perf_counter()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            return response
        finally:
            route = request.scope.get("route")
            REQUEST_DURATION.labels(
                request.method, getattr(route, "path", "bilinmeyen"), str(status)
            ).observe(time.perf_counter() - started)

    @app.get("/metrics", include_in_schema=False)
    def metrics() -> Response:
        # Yalnızca iç ağdan erişilir; Gateway'de bu yol tanımlı değildir.
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


def setup_tracing(app: FastAPI) -> bool:
    """OTEL_EXPORTER_OTLP_ENDPOINT verilmişse izleme başlatılır; çağrı gelen traceparent başlığıyla
    Şube ve Kurye servisinin izine bağlanır. OSRM çağrıları (urllib) ayrı kesit olarak görünür."""
    if not os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT") or os.environ.get("OTEL_SDK_DISABLED") == "true":
        return False
    from opentelemetry import trace
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
    from opentelemetry.instrumentation.urllib import URLLibInstrumentor
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    provider = TracerProvider(
        resource=Resource.create({"service.name": os.environ.get("OTEL_SERVICE_NAME", "route-service"), "service.namespace": "kargoiz"})
    )
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    trace.set_tracer_provider(provider)
    FastAPIInstrumentor.instrument_app(app, excluded_urls="health,metrics")
    URLLibInstrumentor().instrument()
    return True
