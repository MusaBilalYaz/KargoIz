"""İstek ve yanıt şemaları. Alan adları Şube ve Kurye servisinin kullandığı camelCase biçimindedir."""
from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_STOPS = 200


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class Stop(Point):
    id: str = Field(min_length=1, max_length=64)
    # Paketin kapladığı hacim (desi). Araç kapasitesiyle aynı birimdedir.
    demand: float = Field(default=0, ge=0)


class OptimizeRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    depot: Point
    stops: list[Stop] = Field(max_length=MAX_STOPS)
    vehicle_capacity: float = Field(alias="vehicleCapacity", gt=0)
    time_limit_seconds: float = Field(default=2.0, alias="timeLimitSeconds", gt=0, le=10)

    @model_validator(mode="after")
    def stop_ids_must_be_unique(self) -> "OptimizeRequest":
        ids = [stop.id for stop in self.stops]
        if len(ids) != len(set(ids)):
            raise ValueError("Durak kimlikleri benzersiz olmalıdır")
        return self


class Leg(BaseModel):
    stop_id: str = Field(serialization_alias="stopId")
    distance_km: float = Field(serialization_alias="distanceKm")


class OptimizeResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    ordered_stop_ids: list[str] = Field(serialization_alias="orderedStopIds")
    dropped_stop_ids: list[str] = Field(serialization_alias="droppedStopIds")
    total_distance_km: float = Field(serialization_alias="totalDistanceKm")
    # Her duraktan bir önceki duraga (ilki için depodan) mesafe; son eleman depoya dönüş.
    legs: list[Leg]
    return_distance_km: float = Field(serialization_alias="returnDistanceKm")
    solver: str
    solve_time_ms: int = Field(serialization_alias="solveTimeMs")


class PathRequest(BaseModel):
    """Sırayla gezilecek noktalar (en az iki)."""

    points: list[Point] = Field(min_length=2, max_length=MAX_STOPS + 2)


class PathLeg(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    distance_km: float = Field(serialization_alias="distanceKm")


class PathResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    # ROAD: karayolu geometrisi; STRAIGHT: yol servisine ulaşılamadı, noktalar düz çizgiyle birleştirildi.
    source: str
    # [enlem, boylam] çiftleri; çizime ve hareket simülasyonuna doğrudan verilir.
    geometry: list[list[float]]
    distance_km: float = Field(serialization_alias="distanceKm")
    duration_minutes: float | None = Field(default=None, serialization_alias="durationMinutes")
    # Ardışık nokta çiftleri arasındaki mesafe (len(points) - 1 eleman).
    legs: list[PathLeg]
