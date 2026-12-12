import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AppError } from '@kargo/platform';
import { DataSource } from 'typeorm';
import { BILLING_CONFIG, BillingConfig } from '../config';
import { Quote, Tariff } from '../entities';
import { calculatePrice, ParcelMeasurements, TariffDefinition, toLira } from './pricing';
import { isProvince, zoneBetween } from './provinces';

export interface QuoteRequest extends ParcelMeasurements {
  originCity: string;
  destinationCity: string;
}

export interface QuoteView {
  quoteId: string;
  originCity: string;
  destinationCity: string;
  zone: string;
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  desi: number;
  chargeableWeight: number;
  netAmount: number;
  vatAmount: number;
  totalAmount: number;
  currency: 'TRY';
  tariffVersion: number;
  expiresAt: string;
  expired: boolean;
}

export const toQuoteView = (quote: Quote): QuoteView => ({
  quoteId: quote.id,
  originCity: quote.originCity,
  destinationCity: quote.destinationCity,
  zone: quote.zone,
  weightKg: quote.weightKg,
  lengthCm: quote.lengthCm,
  widthCm: quote.widthCm,
  heightCm: quote.heightCm,
  desi: quote.desi,
  chargeableWeight: quote.chargeableWeight,
  netAmount: toLira(quote.netKurus),
  vatAmount: toLira(quote.vatKurus),
  totalAmount: toLira(quote.totalKurus),
  currency: 'TRY',
  tariffVersion: quote.tariffVersion,
  expiresAt: quote.expiresAt.toISOString(),
  expired: quote.expiresAt.getTime() <= Date.now(),
});

@Injectable()
export class PricingService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(BILLING_CONFIG) private readonly config: BillingConfig,
  ) {}

  /** Ücret teklifi (FR-04, FR-10). Teklif kaydedilir; gönderi bu tutarla sabitlenir. */
  async createQuote(request: QuoteRequest): Promise<QuoteView> {
    for (const city of [request.originCity, request.destinationCity]) {
      if (!isProvince(city)) throw AppError.badRequest('UNKNOWN_CITY', `Bilinmeyen il: ${city}`);
    }
    const tariff = await this.currentTariff();
    const zone = zoneBetween(request.originCity, request.destinationCity);
    const price = calculatePrice(request, zone, tariff.definition);
    const quote = this.dataSource.getRepository(Quote).create({
      id: randomUUID(),
      originCity: request.originCity,
      destinationCity: request.destinationCity,
      zone,
      weightKg: request.weightKg,
      lengthCm: request.lengthCm,
      widthCm: request.widthCm,
      heightCm: request.heightCm,
      ...price,
      tariffVersion: tariff.version,
      expiresAt: new Date(Date.now() + this.config.quoteTtlMinutes * 60_000),
    });
    await this.dataSource.getRepository(Quote).insert(quote);
    return toQuoteView(quote);
  }

  async getQuote(id: string): Promise<QuoteView> {
    const quote = await this.dataSource.getRepository(Quote).findOneBy({ id });
    if (!quote) throw AppError.notFound('QUOTE_NOT_FOUND', 'Ücret teklifi bulunamadı');
    return toQuoteView(quote);
  }

  async currentTariff(): Promise<Tariff> {
    const [tariff] = await this.dataSource.getRepository(Tariff).find({ order: { version: 'DESC' }, take: 1 });
    if (!tariff) throw AppError.unavailable('NO_TARIFF', 'Tanımlı tarife yok');
    return tariff;
  }

  /** Yeni tarife sürümü açar; eski teklifler kendi sürümüyle geçerliliğini korur (FR-14). */
  async updateTariff(definition: TariffDefinition, adminId: string): Promise<Tariff> {
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(Tariff);
      const [latest] = await repository.find({ order: { version: 'DESC' }, take: 1 });
      const tariff = repository.create({ version: (latest?.version ?? 0) + 1, definition, createdBy: adminId });
      await repository.insert(tariff);
      return tariff;
    });
  }
}
