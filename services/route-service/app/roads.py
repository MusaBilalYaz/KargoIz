"""Karayolu geometrisi.

Rota optimizasyonu (solver.py) sıralamayı kuş uçuşu mesafeyle bulur; bu modül ise sıralı noktaların
arasındaki gerçek yol çizgisini bir OSRM sunucusundan ister. Harici sunucu yanıt vermezse servis hata
vermez: noktaları düz çizgiyle birleştirir ve bunu `source: STRAIGHT` ile bildirir, böylece rota ve
simülasyon çalışmaya devam eder (UC-04). Ardışık hatalarda sunucu bir süre hiç denenmez.

Varsayılan sunucu OSRM'nin herkese açık demo sunucusudur (yalnızca geliştirme ve gösterim içindir,
yoğun kullanım için uygun değildir). Kendi OSRM'nizi `OSRM_URL` ile verebilirsiniz.
"""
import json
import logging
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from typing import Callable

from .geo import haversine_m
from .models import PathLeg, PathResponse, Point

logger = logging.getLogger("route-service.roads")

DEFAULT_OSRM_URL = "https://router.project-osrm.org"
USER_AGENT = "KargoIz-ders-projesi/1.0 (rota servisi)"
# OSRM tek istekte çok sayıda ara nokta kabul etmez; uzun listeler üst üste binen parçalara bölünür.
MAX_WAYPOINTS_PER_REQUEST = 50
# Yol çizgisinin ilk ve son noktası yola oturtulur; işaretin yoldan uzak kaldığı kısım düz çizgiyle bağlanır.
CONNECTOR_MIN_M = 5.0


class RoadsUnavailable(Exception):
    """OSRM yanıt vermedi ya da rota bulamadı."""


def _round(value: float) -> float:
    return round(value, 5)


class RoadClient:
    def __init__(
        self,
        base_url: str | None,
        timeout_seconds: float = 3.0,
        cooldown_seconds: float = 30.0,
        cache_size: int = 256,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.base_url = (base_url or "").rstrip("/")
        self.timeout_seconds = timeout_seconds
        self.cooldown_seconds = cooldown_seconds
        self.cache_size = cache_size
        self._clock = clock
        self._cache: OrderedDict[tuple, PathResponse] = OrderedDict()
        self._blocked_until = 0.0

    @classmethod
    def from_env(cls) -> "RoadClient":
        return cls(
            os.environ.get("OSRM_URL", DEFAULT_OSRM_URL),
            timeout_seconds=float(os.environ.get("OSRM_TIMEOUT_SECONDS", "3")),
        )

    @property
    def enabled(self) -> bool:
        return bool(self.base_url)

    # ------------------------------------------------------------------ genel arayüz

    def path(self, points: list[Point]) -> PathResponse:
        """Noktaları sırayla gezen yol. Başarısızlıkta düz çizgi döner (source=STRAIGHT)."""
        key = tuple((_round(p.lat), _round(p.lng)) for p in points)
        cached = self._cache.get(key)
        if cached is not None:
            self._cache.move_to_end(key)
            return cached
        if not self.enabled or self._clock() < self._blocked_until:
            return self.straight(points)
        try:
            result = self._road_path(points)
        except RoadsUnavailable as error:
            self._blocked_until = self._clock() + self.cooldown_seconds
            logger.warning("OSRM kullanılamadı (%s); %s sn düz çizgi kullanılacak", error, self.cooldown_seconds)
            return self.straight(points)
        self._cache[key] = result
        while len(self._cache) > self.cache_size:
            self._cache.popitem(last=False)
        return result

    @staticmethod
    def straight(points: list[Point]) -> PathResponse:
        legs = [
            PathLeg(distance_km=round(haversine_m(a.lat, a.lng, b.lat, b.lng) / 1000, 2))
            for a, b in zip(points, points[1:])
        ]
        return PathResponse(
            source="STRAIGHT",
            geometry=[[_round(p.lat), _round(p.lng)] for p in points],
            distance_km=round(sum(leg.distance_km for leg in legs), 2),
            duration_minutes=None,
            legs=legs,
        )

    # ------------------------------------------------------------------ OSRM

    def _road_path(self, points: list[Point]) -> PathResponse:
        geometry: list[list[float]] = []
        legs: list[PathLeg] = []
        duration_s = 0.0
        start = 0
        while start < len(points) - 1:
            chunk = points[start : start + MAX_WAYPOINTS_PER_REQUEST]
            route = self._route(chunk)
            part = [[_round(lat), _round(lng)] for lng, lat in route["geometry"]["coordinates"]]
            geometry.extend(part[1:] if geometry else part)
            legs.extend(PathLeg(distance_km=round(leg["distance"] / 1000, 2)) for leg in route["legs"])
            duration_s += float(route["duration"])
            start += len(chunk) - 1

        first, last = points[0], points[-1]
        if haversine_m(first.lat, first.lng, geometry[0][0], geometry[0][1]) > CONNECTOR_MIN_M:
            geometry.insert(0, [_round(first.lat), _round(first.lng)])
        if haversine_m(last.lat, last.lng, geometry[-1][0], geometry[-1][1]) > CONNECTOR_MIN_M:
            geometry.append([_round(last.lat), _round(last.lng)])
        return PathResponse(
            source="ROAD",
            geometry=geometry,
            distance_km=round(sum(leg.distance_km for leg in legs), 2),
            duration_minutes=round(duration_s / 60, 1),
            legs=legs,
        )

    def _route(self, points: list[Point]) -> dict:
        coordinates = ";".join(f"{p.lng:.6f},{p.lat:.6f}" for p in points)
        query = urllib.parse.urlencode({"overview": "full", "geometries": "geojson", "steps": "false"})
        request = urllib.request.Request(
            f"{self.base_url}/route/v1/driving/{coordinates}?{query}", headers={"User-Agent": USER_AGENT}
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout_seconds) as response:  # noqa: S310
                body = json.loads(response.read())
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
            raise RoadsUnavailable(str(error)) from error
        routes = body.get("routes") if isinstance(body, dict) else None
        if body.get("code") != "Ok" or not routes:
            raise RoadsUnavailable(f"OSRM yanıtı: {body.get('code')}")
        return routes[0]
