"""Rota Optimizasyonu servisi (durumsuz). Yalnızca iç ağdan, Şube ve Kurye servisi tarafından çağrılır."""
from fastapi import Depends, FastAPI

from .observability import setup_metrics, setup_tracing
from .models import OptimizeRequest, OptimizeResponse, PathRequest, PathResponse
from .roads import RoadClient
from .solver import optimize

app = FastAPI(
    title="Rota Optimizasyonu",
    description="Kuryenin teslimat sırasını (OR-Tools) ve gerçek yol çizgisini (OSRM) hesaplar.",
    version="0.2.0",
)

setup_metrics(app)
setup_tracing(app)

roads = RoadClient.from_env()


def get_roads() -> RoadClient:
    return roads


@app.get("/health/live", include_in_schema=False)
def live() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready", include_in_schema=False)
def ready() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/optimize", response_model=OptimizeResponse, response_model_by_alias=True)
def optimize_route(request: OptimizeRequest) -> OptimizeResponse:
    """Depodan başlayıp depoda biten, kapasiteyi aşmayan en kısa teslimat sırasını döner."""
    return optimize(request)


@app.post("/path", response_model=PathResponse, response_model_by_alias=True)
def road_path(request: PathRequest, client: RoadClient = Depends(get_roads)) -> PathResponse:
    """Noktaları sırayla gezen karayolu çizgisi; yol servisi yanıt vermezse düz çizgi (source=STRAIGHT)."""
    return client.path(request.points)
