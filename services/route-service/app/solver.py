"""Teslimat sırası optimizasyonu.

Tek araçlı, kapasiteli rota problemi: araç depodan çıkar, durakları gezer ve depoya döner (FR-32).
Kapasiteyi aşan paketler çözümden çıkarılır (droppedStopIds); bu durakların cezası, bir durağı
gezmenin getireceği yol maliyetinden çok daha yüksek olduğundan çözücü yalnızca kapasite zorunlu
kıldığında durak bırakır.
"""
import math
import time
from dataclasses import dataclass

from ortools.constraint_solver import pywrapcp, routing_enums_pb2

from .geo import haversine_m
from .models import Leg, OptimizeRequest, OptimizeResponse, Stop

# Desi değerleri iki ondalıklıdır; çözücü tamsayı ister.
DEMAND_SCALE = 100
DROP_PENALTY = 10_000_000


@dataclass(frozen=True)
class _Problem:
    request: OptimizeRequest
    matrix: list[list[int]]  # 0 = depo, i = i. durak (1 tabanlı); metre


def _distance_matrix(request: OptimizeRequest) -> list[list[int]]:
    points = [request.depot, *request.stops]
    return [[round(haversine_m(a.lat, a.lng, b.lat, b.lng)) for b in points] for a in points]


def _response(problem: _Problem, order: list[int], dropped: list[int], solver: str, started: float) -> OptimizeResponse:
    stops = problem.request.stops
    matrix = problem.matrix
    legs: list[Leg] = []
    previous = 0
    total_m = 0
    for node in order:
        total_m += matrix[previous][node]
        legs.append(Leg(stop_id=stops[node - 1].id, distance_km=round(matrix[previous][node] / 1000, 2)))
        previous = node
    return_m = matrix[previous][0] if order else 0
    total_m += return_m
    return OptimizeResponse(
        ordered_stop_ids=[stops[node - 1].id for node in order],
        dropped_stop_ids=[stops[node - 1].id for node in dropped],
        total_distance_km=round(total_m / 1000, 2),
        legs=legs,
        return_distance_km=round(return_m / 1000, 2),
        solver=solver,
        solve_time_ms=round((time.perf_counter() - started) * 1000),
    )


def _demand(stop: Stop) -> int:
    return math.ceil(stop.demand * DEMAND_SCALE - 1e-9)


def _nearest_neighbour(problem: _Problem) -> tuple[list[int], list[int]]:
    """OR-Tools çözüm üretemezse kullanılan basit, kapasiteye saygılı yedek yöntem."""
    capacity = round(problem.request.vehicle_capacity * DEMAND_SCALE)
    remaining = set(range(1, len(problem.request.stops) + 1))
    order: list[int] = []
    dropped: list[int] = []
    load = 0
    current = 0
    while remaining:
        node = min(remaining, key=lambda n: (problem.matrix[current][n], n))
        remaining.discard(node)
        demand = _demand(problem.request.stops[node - 1])
        if load + demand > capacity:
            dropped.append(node)
            continue
        load += demand
        order.append(node)
        current = node
    return order, dropped


def optimize(request: OptimizeRequest) -> OptimizeResponse:
    started = time.perf_counter()
    problem = _Problem(request, _distance_matrix(request))
    count = len(request.stops)
    if count == 0:
        return _response(problem, [], [], "TRIVIAL", started)

    capacity = round(request.vehicle_capacity * DEMAND_SCALE)
    demands = [0, *(_demand(stop) for stop in request.stops)]

    # Düğüm 0 depodur, 1..n duraklardır; tek araç vardır ve depodan çıkıp depoya döner.
    manager = pywrapcp.RoutingIndexManager(count + 1, 1, 0)
    routing = pywrapcp.RoutingModel(manager)

    def distance_callback(from_index: int, to_index: int) -> int:
        return problem.matrix[manager.IndexToNode(from_index)][manager.IndexToNode(to_index)]

    transit = routing.RegisterTransitCallback(distance_callback)
    routing.SetArcCostEvaluatorOfAllVehicles(transit)

    def demand_callback(index: int) -> int:
        return demands[manager.IndexToNode(index)]

    demand_index = routing.RegisterUnaryTransitCallback(demand_callback)
    # Araç kapasitesi (desi x 100) bir boyut olarak tanımlanır: araçtaki toplam yük bu sınırı aşamaz.
    routing.AddDimensionWithVehicleCapacity(demand_index, 0, [capacity], True, "Capacity")
    # Her durak bırakılabilir yapılır ama cezası çok yüksektir; çözücü yalnızca kapasite zorunlu kılarsa durak bırakır.
    for node in range(1, count + 1):
        routing.AddDisjunction([manager.NodeToIndex(node)], DROP_PENALTY)

    search = pywrapcp.DefaultRoutingSearchParameters()
    search.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    search.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    seconds = request.time_limit_seconds
    search.time_limit.seconds = int(seconds)
    search.time_limit.nanos = int((seconds - int(seconds)) * 1e9)
    # Küçük problemlerde tüm süreyi beklemek gereksizdir: çözüm bulunduktan sonra iyileştirme durur.
    search.solution_limit = 2000 if count > 12 else 200

    # Çözüm üretilemezse (çok nadir) en yakın komşu yöntemine düşülür; servis yine de bir teslim sırası döner.
    solution = routing.SolveWithParameters(search)
    if solution is None:
        order, dropped = _nearest_neighbour(problem)
        return _response(problem, order, dropped, "NEAREST_NEIGHBOUR", started)

    # Depodan başlayıp çözümde sıradaki düğümler izlenerek teslim sırası okunur.
    order = []
    index = routing.Start(0)
    while not routing.IsEnd(index):
        node = manager.IndexToNode(index)
        if node != 0:
            order.append(node)
        index = solution.Value(routing.NextVar(index))
    visited = set(order)
    dropped = [node for node in range(1, count + 1) if node not in visited]
    return _response(problem, order, dropped, "OR_TOOLS", started)
