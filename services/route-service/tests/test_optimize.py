import time

import pytest
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)
DEPOT = {"lat": 39.9208, "lng": 32.8541}


def payload(stops, capacity=150, **extra):
    return {"depot": DEPOT, "stops": stops, "vehicleCapacity": capacity, **extra}


def stop(stop_id, lat, lng, demand=3):
    return {"id": stop_id, "lat": lat, "lng": lng, "demand": demand}


def test_health():
    assert client.get("/health/live").json() == {"status": "ok"}
    assert client.get("/health/ready").status_code == 200


def test_empty_route():
    body = client.post("/optimize", json=payload([])).json()
    assert body["orderedStopIds"] == []
    assert body["totalDistanceKm"] == 0
    assert body["solver"] == "TRIVIAL"


def test_collinear_stops_are_visited_in_distance_order():
    # Depodan doğuya doğru artan uzaklıkta üç durak; verilen sıra bilerek karışık.
    stops = [stop("far", 39.9208, 33.10), stop("near", 39.9208, 32.90), stop("mid", 39.9208, 33.00)]
    body = client.post("/optimize", json=payload(stops)).json()
    assert body["orderedStopIds"] == ["near", "mid", "far"]
    assert body["droppedStopIds"] == []
    assert body["solver"] == "OR_TOOLS"


def test_route_returns_to_depot_and_total_includes_return_leg():
    stops = [stop("a", 39.9208, 33.00), stop("b", 39.9208, 33.10)]
    body = client.post("/optimize", json=payload(stops)).json()
    legs_total = sum(leg["distanceKm"] for leg in body["legs"])
    assert body["returnDistanceKm"] > 0
    assert body["totalDistanceKm"] == pytest.approx(legs_total + body["returnDistanceKm"], abs=0.02)
    # Doğrusal güzergâhta depodan en uzak durağa gidip dönmek, ilk iki ayağın iki katı mesafedir.
    assert body["totalDistanceKm"] == pytest.approx(2 * legs_total, rel=0.01)


def test_optimized_route_is_not_longer_than_given_order():
    # Zikzak yapan bir sıra, doğrusal sıradan uzundur; çözücü bunu düzeltmelidir.
    stops = [stop("s1", 39.95, 32.80), stop("s2", 39.88, 32.95), stop("s3", 39.96, 32.82), stop("s4", 39.87, 32.97), stop("s5", 39.94, 32.79)]
    body = client.post("/optimize", json=payload(stops)).json()
    from app.geo import haversine_m

    def length(order):
        points = [(DEPOT["lat"], DEPOT["lng"])] + [(s["lat"], s["lng"]) for oid in order for s in stops if s["id"] == oid]
        points.append(points[0])
        return sum(haversine_m(*points[i], *points[i + 1]) for i in range(len(points) - 1)) / 1000

    given = [s["id"] for s in stops]
    assert length(body["orderedStopIds"]) <= length(given) + 0.01
    assert sorted(body["orderedStopIds"]) == sorted(given)


def test_capacity_is_never_exceeded_and_overflow_is_dropped():
    # 4 paket x 40 desi, kapasite 100 desi: en fazla 2 paket taşınabilir.
    stops = [stop(f"p{i}", 39.92 + i * 0.01, 32.86, demand=40) for i in range(4)]
    body = client.post("/optimize", json=payload(stops, capacity=100)).json()
    assert len(body["orderedStopIds"]) == 2
    assert len(body["droppedStopIds"]) == 2
    assert set(body["orderedStopIds"]) | set(body["droppedStopIds"]) == {f"p{i}" for i in range(4)}


def test_all_stops_fit_when_capacity_is_enough():
    stops = [stop(f"p{i}", 39.92 + i * 0.01, 32.86, demand=10) for i in range(5)]
    body = client.post("/optimize", json=payload(stops, capacity=50)).json()
    assert len(body["orderedStopIds"]) == 5
    assert body["droppedStopIds"] == []


def test_fractional_desi_is_respected():
    stops = [stop("a", 39.93, 32.86, demand=2.6), stop("b", 39.94, 32.86, demand=2.6)]
    body = client.post("/optimize", json=payload(stops, capacity=5)).json()
    assert len(body["orderedStopIds"]) == 1 and len(body["droppedStopIds"]) == 1


def test_duplicate_stop_ids_are_rejected():
    response = client.post("/optimize", json=payload([stop("a", 39.9, 32.8), stop("a", 39.91, 32.81)]))
    assert response.status_code == 422


@pytest.mark.parametrize(
    "body",
    [
        {"stops": [], "vehicleCapacity": 10},
        {"depot": DEPOT, "stops": [], "vehicleCapacity": 0},
        {"depot": {"lat": 120, "lng": 32}, "stops": [], "vehicleCapacity": 10},
        {"depot": DEPOT, "stops": [{"id": "a", "lat": 39.9, "lng": 32.8, "demand": -1}], "vehicleCapacity": 10},
        {"depot": DEPOT, "stops": [], "vehicleCapacity": 10, "timeLimitSeconds": 60},
    ],
)
def test_invalid_requests_return_422(body):
    assert client.post("/optimize", json=body).status_code == 422


def test_too_many_stops_are_rejected():
    stops = [stop(f"p{i}", 39.9, 32.8, 1) for i in range(201)]
    assert client.post("/optimize", json=payload(stops, capacity=1000)).status_code == 422


def test_response_time_for_a_typical_day():
    # Bir kuryenin tipik günü: 25 durak. Süre sınırı 2 sn olsa da yanıt bunun altında dönmelidir (NFR-16).
    stops = [stop(f"p{i}", 39.85 + (i * 7 % 13) * 0.01, 32.75 + (i * 5 % 11) * 0.01, 3) for i in range(25)]
    started = time.perf_counter()
    body = client.post("/optimize", json=payload(stops, capacity=150, timeLimitSeconds=2)).json()
    assert time.perf_counter() - started < 3
    assert len(body["orderedStopIds"]) == 25
