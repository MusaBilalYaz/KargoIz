from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_metrics_endpoint_reports_request_duration_by_route_template():
    client.post("/optimize", json={"depot": {"lat": 39.9, "lng": 32.8}, "stops": [], "vehicleCapacity": 10})
    body = client.get("/metrics").text
    assert 'http_request_duration_seconds_count{method="POST",route="/optimize",status="200"}' in body
    assert "process_cpu_seconds_total" in body


def test_health_and_metrics_calls_are_not_measured():
    client.get("/health/live")
    client.get("/metrics")
    body = client.get("/metrics").text
    assert 'route="/health/live"' not in body
    assert 'route="/metrics"' not in body
