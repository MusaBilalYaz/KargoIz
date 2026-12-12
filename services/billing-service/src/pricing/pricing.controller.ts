import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { AppError, AuthUser, CurrentUser, Public, Roles } from '@kargo/platform';
import { IsIn, IsInt, IsNumber, IsObject, IsString, Max, Min } from 'class-validator';
import { TariffDefinition, toLira } from './pricing';
import { PricingService, QuoteView } from './pricing.service';
import { PROVINCES, Province, ZONES } from './provinces';

const CITY_NAMES = PROVINCES.map((province) => province.name);

export class QuoteDto {
  @ApiProperty({ example: 'İstanbul' })
  @IsString()
  @IsIn(CITY_NAMES, { message: 'originCity bilinen bir il olmalı' })
  originCity: string;

  @ApiProperty({ example: 'Ankara' })
  @IsString()
  @IsIn(CITY_NAMES, { message: 'destinationCity bilinen bir il olmalı' })
  destinationCity: string;

  @ApiProperty({ example: 2.5, description: 'Gerçek ağırlık (kg)' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.1)
  @Max(100)
  weightKg: number;

  @ApiProperty({ example: 40 })
  @IsInt()
  @Min(1)
  @Max(200)
  lengthCm: number;

  @ApiProperty({ example: 30 })
  @IsInt()
  @Min(1)
  @Max(200)
  widthCm: number;

  @ApiProperty({ example: 20 })
  @IsInt()
  @Min(1)
  @Max(200)
  heightCm: number;
}

export class TariffDto {
  @ApiProperty({ example: 20 })
  @IsInt()
  @Min(0)
  @Max(50)
  vatRatePercent: number;

  @ApiProperty({
    description: 'Bölge başına desi basamakları ve fiyatları (TL)',
    example: { SEHIR_ICI: { brackets: [{ maxDesi: 1, price: 95 }], extraPerDesi: 12 } },
  })
  @IsObject()
  zones: Record<string, { brackets: { maxDesi: number; price: number }[]; extraPerDesi: number }>;
}

/** Yöneticinin girdiği TL cinsinden tarifeyi doğrular ve kuruşa çevirir. */
export function toTariffDefinition(dto: TariffDto): TariffDefinition {
  const zones = {} as TariffDefinition['zones'];
  for (const zone of ZONES) {
    const input = dto.zones?.[zone];
    if (!input || !Array.isArray(input.brackets) || input.brackets.length === 0) {
      throw AppError.badRequest('INVALID_TARIFF', `${zone} bölgesi için en az bir basamak gerekli`);
    }
    let previous = 0;
    const brackets = input.brackets.map(({ maxDesi, price }) => {
      if (!(maxDesi > previous) || !(price > 0)) {
        throw AppError.badRequest('INVALID_TARIFF', `${zone}: basamaklar artan sırada ve fiyatlar pozitif olmalı`);
      }
      previous = maxDesi;
      return { maxDesi, priceKurus: Math.round(price * 100) };
    });
    if (!(input.extraPerDesi >= 0)) {
      throw AppError.badRequest('INVALID_TARIFF', `${zone}: extraPerDesi negatif olamaz`);
    }
    zones[zone] = { brackets, extraPerDesiKurus: Math.round(input.extraPerDesi * 100) };
  }
  return { vatRatePercent: dto.vatRatePercent, zones };
}

const tariffView = (version: number, definition: TariffDefinition, createdAt: Date) => ({
  version,
  createdAt: createdAt.toISOString(),
  vatRatePercent: definition.vatRatePercent,
  zones: Object.fromEntries(
    Object.entries(definition.zones).map(([zone, tariff]) => [
      zone,
      {
        brackets: tariff.brackets.map((b) => ({ maxDesi: b.maxDesi, price: toLira(b.priceKurus) })),
        extraPerDesi: toLira(tariff.extraPerDesiKurus),
      },
    ]),
  ),
});

@ApiTags('quotes')
@Controller('quotes')
export class QuotesController {
  constructor(private readonly pricing: PricingService) {}

  @Public()
  @Get('provinces')
  @ApiOperation({ summary: '81 il ve coğrafi bölgeleri' })
  provinces(): Province[] {
    return PROVINCES;
  }

  @Public()
  @Post()
  @ApiOperation({ summary: 'Ücret teklifi (FR-04, FR-10); 15 dakika geçerlidir' })
  create(@Body() dto: QuoteDto): Promise<QuoteView> {
    return this.pricing.createQuote(dto);
  }

  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'Teklif ayrıntısı; Gönderi servisi tutarı buradan sabitler' })
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<QuoteView> {
    return this.pricing.getQuote(id);
  }
}

@ApiTags('tariffs')
@ApiBearerAuth()
@Roles('admin')
@Controller('tariffs')
export class TariffsController {
  constructor(private readonly pricing: PricingService) {}

  @Get()
  @ApiOperation({ summary: 'Geçerli tarife' })
  async current() {
    const tariff = await this.pricing.currentTariff();
    return tariffView(tariff.version, tariff.definition, tariff.createdAt);
  }

  @Put()
  @ApiOperation({ summary: 'Yeni tarife sürümü; yalnızca yeni teklifleri etkiler (FR-14)' })
  async update(@Body() dto: TariffDto, @CurrentUser() user: AuthUser) {
    const tariff = await this.pricing.updateTariff(toTariffDefinition(dto), user.id);
    return tariffView(tariff.version, tariff.definition, tariff.createdAt);
  }
}
