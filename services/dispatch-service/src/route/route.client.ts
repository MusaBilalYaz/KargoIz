import { Inject, Injectable, Logger } from '@nestjs/common';
import { CircuitBreaker, CircuitOpenError, withTimeout } from '@kargo/platform';
import { DISPATCH_CONFIG, DispatchConfig } from '../config';
import type { LatLng } from '../domain/geo';

export interface RouteStop extends LatLng {
  id: string;
  /** Paketin hacmi, desi. */
  demand: number;
}

export interface RouteRequest {
  depot: LatLng;
  stops: RouteStop[];
  vehicleCapacity: number;
}

export interface RouteResult {
  orderedStopIds: string[];
  droppedStopIds: string[];
  totalDistanceKm: number;
  legs: { stopId: string; distanceKm: number }[];
  returnDistanceKm: number;
  solver: string;
}

/** Noktaları sırayla gezen yol çizgisi. */
export interface RoadPath {
  /** ROAD: karayolu; STRAIGHT: yol servisine ulaşılamadı, noktalar düz çizgiyle birleştirildi. */
  source: 'ROAD' | 'STRAIGHT';
  /** [enlem, boylam] çiftleri. */
  geometry: [number, number][];
  distanceKm: number;
  durationMinutes: number | null;
  /** Ardışık nokta çiftleri arası mesafe. */
  legs: { distanceKm: number }[];
}

export const ROUTE_PLANNER = Symbol('ROUTE_PLANNER');

/** Rota hesaplayan bileşenin portu. Testlerde sahte bir uygulama bağlanır. */
export interface RoutePlanner {
  /** Hata durumunda (zaman aşımı, devre açık, 5xx) hata fırlatır; çağıran atama sırasına döner. */
  optimize(request: RouteRequest): Promise<RouteResult>;
  /** Noktaları sırayla gezen yol çizgisi. Hata durumunda hata fırlatır; çağıran düz çizgiyle devam eder. */
  path(points: LatLng[]): Promise<RoadPath>;
}

/**
 * Servisler arası iki senkron çağrıdan ikincisi (rapor 7.3): Rota servisi. 4 sn zaman aşımı ve devre kesici
 * vardır; servis yanıt vermezse kurye listesi atama sırasıyla gösterilir, dağıtım engellenmez (UC-04, NFR-04).
 */
@Injectable()
export class HttpRoutePlanner implements RoutePlanner {
  private readonly logger = new Logger('RoutePlanner');
  private readonly breaker = new CircuitBreaker({
    name: 'route-service',
    failureThreshold: 3,
    resetTimeoutMs: 15_000,
    onStateChange: (from, to) => this.logger.warn(`Devre kesici durumu: ${from} -> ${to}`),
  });

  constructor(@Inject(DISPATCH_CONFIG) private readonly config: DispatchConfig) {}

  optimize(request: RouteRequest): Promise<RouteResult> {
    return this.post<RouteResult>('/optimize', { ...request, timeLimitSeconds: 2 });
  }

  path(points: LatLng[]): Promise<RoadPath> {
    return this.post<RoadPath>('/path', { points });
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    try {
      return await this.breaker.execute(() =>
        withTimeout(async (signal) => {
          const response = await fetch(`${this.config.routeServiceUrl}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
          });
          if (!response.ok) throw new Error(`Rota servisi HTTP ${response.status} döndü`);
          return (await response.json()) as T;
        }, this.config.routeTimeoutMs),
      );
    } catch (error) {
      const reason = error instanceof CircuitOpenError ? 'devre açık' : String((error as Error).message);
      this.logger.warn(`Rota servisine ulaşılamadı (${reason})`);
      throw error;
    }
  }
}
