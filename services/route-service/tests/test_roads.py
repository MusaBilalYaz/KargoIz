import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from fastapi.testclient import TestClient

from app.main import app, get_roads
from app.models import Point
from app.roads import RoadClient

A = Point(lat=39.9208, lng=32.8541)
B = Point(lat=39.9300, lng=32.8700)
C = Point(lat=39.9400, lng=32.8900)


class FakeOsrm:
    """OSRM'nin /route/v1/driving yanıt biçimini taklit eden yerel sunucu."""

    def __init__(self) -> None:
        self.requests: list[str] = []
        self.fail = False
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                outer.requests.append(self.path)
                if outer.fail:
                    self.send_response(500)
                    self.end_headers()
                    return
                coords = self.path.split("/driving/")[1].split("?")[0].split(";")
                points = [tuple(map(float, c.split(","))) for c in coords]
                # Yola oturtma: her noktayı 0,0001 derece kaydır, aralara bir ara nokta ekle.
                snapped = [(lng + 0.0001, lat + 0.0001) for lng, lat in points]
                line = []
                for (x1, y1), (x2, y2) in zip(snapped, snapped[1:]):
                    line += [[x1, y1], [(x1 + x2) / 2, y1], [x2, y2]]
                body = {
                    "code": "Ok",
                    "routes": [
                        {
                            "distance": 1000.0 * (len(points) - 1),
                            "duration": 120.0 * (len(points) - 1),
                            "geometry": {"type": "LineString", "coordinates": line},
                            "legs": [{"distance": 1000.0, "duration": 120.0} for _ in points[1:]],
                        }
                    ],
                }
                data = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):  # sessiz
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()


@pytest.fixture()
def osrm():
    server = FakeOsrm()
    yield server
    server.close()


def test_road_geometry_is_parsed_and_swapped_to_lat_lng(osrm):
    result = RoadClient(osrm.url).path([A, B])
    assert result.source == "ROAD"
    assert result.distance_km == 1.0
    assert result.duration_minutes == 2.0
    assert [leg.distance_km for leg in result.legs] == [1.0]
    # OSRM [boylam, enlem] verir; servis [enlem, boylam] döner.
    assert result.geometry[1][0] == pytest.approx(A.lat + 0.0001, abs=1e-5)
    assert result.geometry[1][1] == pytest.approx(A.lng + 0.0001, abs=1e-5)


def test_ends_are_connected_to_the_requested_points(osrm):
    result = RoadClient(osrm.url).path([A, B])
    # Yola oturan uç nokta ~14 m uzakta: istenen nokta çizginin başına ve sonuna eklenir.
    assert result.geometry[0] == [A.lat, A.lng]
    assert result.geometry[-1] == [B.lat, B.lng]


def test_multi_waypoint_route_has_a_leg_per_pair(osrm):
    result = RoadClient(osrm.url).path([A, B, C])
    assert [leg.distance_km for leg in result.legs] == [1.0, 1.0]
    assert result.distance_km == 2.0


def test_long_routes_are_split_into_overlapping_requests(osrm):
    points = [Point(lat=39.9 + i * 0.001, lng=32.8 + i * 0.001) for i in range(120)]
    result = RoadClient(osrm.url).path(points)
    assert len(osrm.requests) == 3  # 50 + 50 + 21 nokta (parçalar uç noktada birleşir)
    assert len(result.legs) == 119


def test_identical_requests_are_cached(osrm):
    client = RoadClient(osrm.url)
    first = client.path([A, B])
    second = client.path([A, B])
    assert first is second
    assert len(osrm.requests) == 1


def test_server_error_falls_back_to_straight_line(osrm):
    osrm.fail = True
    result = RoadClient(osrm.url).path([A, B])
    assert result.source == "STRAIGHT"
    assert result.geometry == [[A.lat, A.lng], [B.lat, B.lng]]
    assert result.duration_minutes is None
    assert result.distance_km > 0


def test_failure_pauses_further_attempts_until_cooldown_ends(osrm):
    now = [100.0]
    client = RoadClient(osrm.url, cooldown_seconds=30, clock=lambda: now[0])
    osrm.fail = True
    assert client.path([A, B]).source == "STRAIGHT"
    osrm.fail = False
    assert client.path([A, C]).source == "STRAIGHT"  # bekleme süresi dolmadı: ağa gidilmez
    assert len(osrm.requests) == 1
    now[0] += 31
    assert client.path([A, C]).source == "ROAD"


def test_unreachable_server_falls_back_without_raising():
    result = RoadClient("http://127.0.0.1:1", timeout_seconds=0.5).path([A, B])
    assert result.source == "STRAIGHT"


def test_disabled_client_never_calls_out():
    client = RoadClient("")
    assert not client.enabled
    assert client.path([A, B]).source == "STRAIGHT"


def test_osrm_no_route_code_falls_back(osrm):
    class NoRoute(RoadClient):
        def _route(self, points):  # noqa: ANN001
            from app.roads import RoadsUnavailable

            raise RoadsUnavailable("NoRoute")

    assert NoRoute(osrm.url).path([A, B]).source == "STRAIGHT"


def test_path_endpoint_contract(osrm):
    app.dependency_overrides[get_roads] = lambda: RoadClient(osrm.url)
    try:
        client = TestClient(app)
        body = client.post("/path", json={"points": [{"lat": A.lat, "lng": A.lng}, {"lat": B.lat, "lng": B.lng}]}).json()
        assert body["source"] == "ROAD"
        assert set(body) == {"source", "geometry", "distanceKm", "durationMinutes", "legs"}
        assert body["legs"] == [{"distanceKm": 1.0}]
        assert client.post("/path", json={"points": [{"lat": A.lat, "lng": A.lng}]}).status_code == 422
        assert client.post("/path", json={"points": [{"lat": 99, "lng": 0}, {"lat": 0, "lng": 0}]}).status_code == 422
    finally:
        app.dependency_overrides.clear()
