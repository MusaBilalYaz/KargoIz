import { Inject, Injectable, Logger } from '@nestjs/common';
import { AppError, EventEnvelope } from '@kargo/platform';
import { applyEvent, PublicTracking, toPublic } from './domain/record';
import { TRACKING_CACHE, TrackingCache } from './store/tracking-cache';
import { TRACKING_STORE, TrackingStore, VersionConflictError } from './store/tracking-store';

const MAX_WRITE_ATTEMPTS = 5;
export const TRACKING_NUMBER_PATTERN = /^KT[0-9]{12}$/;

/** Boşluk ve tireleri atar, büyük harfe çevirir: "kt 1234-5678-9012" → "KT123456789012". */
export const normalizeTrackingNumber = (input: string): string => input.replace(/[\s-]/g, '').toUpperCase();

/**
 * Takip servisi: olayları okuma modeline (MongoDB belgesi) yansıtır ve herkese açık sorguyu yanıtlar.
 * Okuma yolu Redis önbelleği üzerinden geçer (cache-aside); önbellek çökse de sorgu veritabanından yanıtlanır.
 */
@Injectable()
export class TrackingService {
  private readonly logger = new Logger(TrackingService.name);

  constructor(
    @Inject(TRACKING_STORE) private readonly store: TrackingStore,
    @Inject(TRACKING_CACHE) private readonly cache: TrackingCache,
  ) {}

  /** Olayı uygular. Çakışmada kaydı yeniden okuyup tekrar dener; aynı olay tekrar gelirse etkisizdir. */
  async onEvent(event: EventEnvelope): Promise<void> {
    const trackingNumber = String((event.payload as Record<string, unknown>).trackingNumber ?? '');
    if (!TRACKING_NUMBER_PATTERN.test(trackingNumber)) return;
    for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
      const current = await this.store.find(trackingNumber);
      const next = applyEvent(current, event as Parameters<typeof applyEvent>[1]);
      if (!next) return;
      try {
        await this.store.save(next, current?.version ?? 0);
        await this.dropCache(trackingNumber);
        return;
      } catch (error) {
        if (!(error instanceof VersionConflictError)) throw error;
        this.logger.warn({ trackingNumber, attempt }, 'Takip kaydı çakışması, yeniden deneniyor');
      }
    }
    throw new Error(`Takip kaydı ${MAX_WRITE_ATTEMPTS} denemede güncellenemedi: ${trackingNumber}`);
  }

  async get(input: string): Promise<PublicTracking> {
    const trackingNumber = normalizeTrackingNumber(input);
    if (!TRACKING_NUMBER_PATTERN.test(trackingNumber)) {
      throw AppError.badRequest('INVALID_TRACKING_NUMBER', 'Takip numarası KT ile başlayan 12 haneli bir numara olmalıdır');
    }
    const cached = await this.cache.get(trackingNumber).catch(() => null);
    if (cached) return cached;
    const record = await this.store.find(trackingNumber);
    if (!record) throw AppError.notFound('TRACKING_NOT_FOUND', 'Bu takip numarasıyla kayıtlı bir gönderi bulunamadı');
    const view = toPublic(record);
    await this.cache.set(trackingNumber, view).catch(() => undefined);
    return view;
  }

  private async dropCache(trackingNumber: string): Promise<void> {
    try {
      await this.cache.invalidate(trackingNumber);
    } catch (error) {
      // Önbellek silinemediyse TTL (5 dk) sonunda kendiliğinden yenilenir; olay işleme başarısız sayılmaz.
      this.logger.warn({ trackingNumber, err: error }, 'Önbellek temizlenemedi');
    }
  }
}
