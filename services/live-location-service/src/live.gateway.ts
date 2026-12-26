import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { PUBLIC_KEY, registerGauge, verifyAccessToken } from '@kargo/platform';
import type { Server } from 'node:http';
import { RawData, WebSocket, WebSocketServer } from 'ws';
import type { LiveMessage } from './domain/types';
import { LiveService } from './live.service';
import { LIVE_STORE, LiveStore } from './store/live-store';

export const WS_PATH = '/api/live/ws';
/** Bağlandıktan sonra bu sürede abone olmayan istemcinin bağlantısı kapatılır. */
const DEFAULT_SUBSCRIBE_TIMEOUT_MS = 5000;
const HEARTBEAT_MS = 30_000;

interface Subscription {
  /** Yönetici: tüm kuryeleri izler. */
  all: boolean;
  courierId?: string;
  shipmentId?: string;
  alive: boolean;
}

/**
 * Konum yayını: istemci bağlandıktan sonra ilk iletide abone olur; hangi konumları alacağı kimliğine göre belirlenir.
 *  - { type: 'subscribe', link: '<belirteç>' }              alıcı, yalnızca o pakete ait kurye
 *  - { type: 'subscribe', accessToken, shipmentId }          gönderici (kendi paketi) veya yönetici
 *  - { type: 'subscribe', accessToken, scope: 'all' }        yönetici, tüm kuryeler
 * Tarayıcı WebSocket'i yetkilendirme başlığı gönderemediği için kimlik ilk iletide taşınır.
 * Kopyalar arası dağıtım Redis pub/sub ile yapılır; her kopya yalnızca kendi istemcilerine yazar.
 */
@Injectable()
export class LiveGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(LiveGateway.name);
  private wss: WebSocketServer | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private readonly subscriptions = new Map<WebSocket, Subscription>();

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly live: LiveService,
    @Inject(LIVE_STORE) private readonly store: LiveStore,
    @Inject(PUBLIC_KEY) private readonly publicKey: string,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const server = this.adapterHost.httpAdapter.getHttpServer() as Server;
    this.wss = new WebSocketServer({ server, path: WS_PATH, maxPayload: 4096 });
    this.wss.on('connection', (socket) => this.onConnection(socket));
    registerGauge('live_ws_connections', 'Açık canlı konum WebSocket bağlantıları', async () => this.clientCount);
    await this.store.subscribe((message) => this.fanOut(message));
    this.heartbeat = setInterval(() => this.ping(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.heartbeat);
    for (const socket of this.subscriptions.keys()) socket.terminate();
    await new Promise<void>((resolve) => (this.wss ? this.wss.close(() => resolve()) : resolve()));
  }

  get clientCount(): number {
    return this.wss?.clients.size ?? 0;
  }

  private onConnection(socket: WebSocket): void {
    const timeoutMs = Number(process.env.LIVE_SUBSCRIBE_TIMEOUT_MS ?? DEFAULT_SUBSCRIBE_TIMEOUT_MS);
    const timer = setTimeout(() => socket.close(4408, 'Abonelik süresi doldu'), timeoutMs);
    let subscribed = false;
    socket.on('message', (raw) => {
      if (subscribed) return; // abonelik bağlantı başına bir kez yapılır
      subscribed = true;
      clearTimeout(timer);
      void this.subscribe(socket, raw).catch((error) => {
        this.logger.warn(`Abonelik başarısız: ${(error as Error).message}`);
        this.reject(socket, 'SUBSCRIBE_FAILED', 'Abonelik şu anda yapılamadı');
      });
    });
    socket.on('pong', () => {
      const sub = this.subscriptions.get(socket);
      if (sub) sub.alive = true;
    });
    socket.on('close', () => {
      clearTimeout(timer);
      this.subscriptions.delete(socket);
    });
    socket.on('error', () => socket.terminate());
  }

  // Üç abonelik yolu vardır: SMS bağlantısıyla alıcı, kendi gönderisini izleyen müşteri (JWT) ve
  // tüm kuryeleri izleyen yönetici. Yetki her yolda burada denetlenir.
  private async subscribe(socket: WebSocket, raw: RawData): Promise<void> {
    let request: { type?: string; link?: string; accessToken?: string; shipmentId?: string; scope?: string };
    try {
      request = JSON.parse(raw.toString());
    } catch {
      return this.reject(socket, 'BAD_REQUEST', 'İleti çözümlenemedi');
    }
    if (request.type !== 'subscribe') return this.reject(socket, 'BAD_REQUEST', 'Önce abone olunmalıdır');

    if (typeof request.link === 'string') {
      const link = await this.live.linkForAccess(request.link);
      if (!link) return this.reject(socket, 'LINK_INVALID', 'Takip bağlantısı geçersiz veya süresi dolmuş');
      return this.accept(socket, { all: false, courierId: link.courierId, shipmentId: link.shipmentId, alive: true }, await this.live.buildView(link));
    }

    if (typeof request.accessToken === 'string') {
      let user;
      try {
        user = verifyAccessToken(request.accessToken, this.publicKey);
      } catch {
        return this.reject(socket, 'INVALID_TOKEN', 'Belirteç geçersiz veya süresi dolmuş');
      }
      if (request.scope === 'all') {
        if (user.role !== 'admin') return this.reject(socket, 'FORBIDDEN', 'Bu işlem için yetkiniz yok');
        return this.accept(socket, { all: true, alive: true }, { couriers: await this.live.couriers() });
      }
      if (typeof request.shipmentId === 'string') {
        const link = await this.live.linkForShipment(request.shipmentId);
        if (!link || link.status !== 'ACTIVE') return this.reject(socket, 'LIVE_NOT_AVAILABLE', 'Bu gönderi şu anda dağıtımda değil');
        if (user.role !== 'admin' && link.customerId !== user.id) return this.reject(socket, 'FORBIDDEN', 'Bu işlem için yetkiniz yok');
        return this.accept(socket, { all: false, courierId: link.courierId, shipmentId: link.shipmentId, alive: true }, await this.live.buildView(link));
      }
    }
    return this.reject(socket, 'BAD_REQUEST', 'Abonelik isteği geçersiz');
  }

  private accept(socket: WebSocket, subscription: Subscription, snapshot: object): void {
    this.subscriptions.set(socket, subscription);
    this.send(socket, { type: 'snapshot', ...snapshot });
  }

  private reject(socket: WebSocket, code: string, message: string): void {
    this.send(socket, { type: 'error', code, message });
    socket.close(4401, code);
  }

  private send(socket: WebSocket, payload: object): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
  }

  /** Redis'ten gelen iletiyi ilgili istemcilere iletir. */
  fanOut(message: LiveMessage): void {
    for (const [socket, sub] of this.subscriptions) {
      if (message.kind === 'location') {
        if (sub.all || sub.courierId === message.courierId) {
          this.send(socket, { type: 'location', courierId: sub.all ? message.courierId : undefined, ...message.location });
        }
      } else if (sub.all) {
        this.send(socket, { type: 'link-closed', shipmentId: message.shipmentId, courierId: message.courierId, status: message.status });
      } else if (sub.shipmentId === message.shipmentId) {
        this.send(socket, { type: 'closed', status: message.status });
        socket.close(1000, 'closed');
      }
    }
  }

  private ping(): void {
    for (const [socket, sub] of this.subscriptions) {
      if (!sub.alive) {
        socket.terminate();
        continue;
      }
      sub.alive = false;
      socket.ping();
    }
  }
}
