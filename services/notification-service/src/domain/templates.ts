import { EVENTS, EventEnvelope } from '@kargo/platform';
import type { Audience, Channel } from './entities';

/** Bir olaydan çıkan, henüz gönderilmemiş bildirim taslağı. */
export interface Draft {
  kind: NotificationKind;
  audience: Audience;
  channel: Channel;
  shipmentId?: string;
  customerId?: string;
  trackingNumber?: string | null;
  /** Şablonu dolduran, olaydan alınmış veriler. Kişisel veri içermez; adlar gönderim anında çözülür. */
  data: Record<string, unknown>;
}

export type NotificationKind =
  | 'WELCOME'
  | 'SHIPMENT_CREATED'
  | 'SHIPMENT_CANCELLED'
  | 'REFUND_ISSUED'
  | 'ADDITIONAL_CHARGE'
  | 'OUT_FOR_DELIVERY'
  | 'TRACKING_LINK'
  | 'DELIVERED'
  | 'DELIVERY_FAILED'
  | 'RETURN_INITIATED'
  | 'RETURNED_TO_SENDER';

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/**
 * Olay türüne göre hangi bildirimlerin üretileceğini belirler (FR-26). Saf bir fonksiyondur;
 * veritabanına veya ağa dokunmaz, bu yüzden tek başına test edilir. Tanınmayan olaylar için boş liste döner.
 */
export function draftsFor(event: EventEnvelope): Draft[] {
  const p = event.payload as Record<string, unknown>;
  const shipmentId = text(p.shipmentId);
  const trackingNumber = text(p.trackingNumber) ?? null;
  const base = { shipmentId, trackingNumber };

  switch (event.eventType) {
    case EVENTS.UserRegistered: {
      const userId = text(p.userId);
      // Personel ve kurye hesaplarını yönetici açar; yalnızca müşteriler hoş geldin iletisi alır.
      if (!userId || p.role !== 'customer') return [];
      return [{ kind: 'WELCOME', audience: 'USER', channel: 'EMAIL', customerId: userId, data: {} }];
    }
    case EVENTS.ShipmentCreated:
      return [
        {
          ...base,
          kind: 'SHIPMENT_CREATED',
          audience: 'SENDER',
          channel: 'EMAIL',
          customerId: text(p.customerId),
          data: {
            originCity: p.originCity,
            destinationCity: p.destinationCity,
            dropOffDeadline: text(p.dropOffDeadline),
            totalAmount: num(p.totalAmount),
          },
        },
      ];
    case EVENTS.ShipmentCancelled:
      // Ödeme öncesi iptallerde takip numarası yoktur; yine de gönderici bilgilendirilir.
      return [
        {
          ...base,
          kind: 'SHIPMENT_CANCELLED',
          audience: 'SENDER',
          channel: 'EMAIL',
          customerId: text(p.customerId),
          data: { reason: text(p.reason) },
        },
      ];
    case EVENTS.RefundIssued:
      return [{ ...base, kind: 'REFUND_ISSUED', audience: 'SENDER', channel: 'EMAIL', data: { amount: num(p.amount), cardLast4: text(p.cardLast4) } }];
    case EVENTS.AdditionalChargeIssued:
      return [
        {
          ...base,
          kind: 'ADDITIONAL_CHARGE',
          audience: 'SENDER',
          channel: 'EMAIL',
          data: { amount: num(p.amount), newTotal: num(p.newTotal) },
        },
      ];
    case EVENTS.ShipmentOutForDelivery:
      return [
        { ...base, kind: 'OUT_FOR_DELIVERY', audience: 'SENDER', channel: 'EMAIL', customerId: text(p.customerId), data: { courierName: text(p.courierName) } },
        { ...base, kind: 'OUT_FOR_DELIVERY', audience: 'RECIPIENT', channel: 'SMS', data: {} },
      ];
    case EVENTS.LiveTrackingLinkCreated:
      return [
        {
          ...base,
          kind: 'TRACKING_LINK',
          audience: 'RECIPIENT',
          channel: 'SMS',
          data: { token: text(p.token), expiresAt: text(p.expiresAt) },
        },
      ];
    case EVENTS.ShipmentDelivered:
      return [
        { ...base, kind: 'DELIVERED', audience: 'SENDER', channel: 'EMAIL', data: { deliveryType: text(p.deliveryType), receivedBy: text(p.receivedBy) } },
        { ...base, kind: 'DELIVERED', audience: 'RECIPIENT', channel: 'SMS', data: { deliveryType: text(p.deliveryType) } },
      ];
    case EVENTS.DeliveryFailed: {
      const data = { reasonLabel: text(p.reasonLabel), attemptsLeft: num(p.attemptsLeft) ?? 0, branchName: text(p.branchName) };
      return [
        { ...base, kind: 'DELIVERY_FAILED', audience: 'SENDER', channel: 'EMAIL', data },
        { ...base, kind: 'DELIVERY_FAILED', audience: 'RECIPIENT', channel: 'SMS', data },
      ];
    }
    case EVENTS.ShipmentReturnInitiated: {
      const data = { reasonLabel: text(p.reasonLabel), branchName: text(p.branchName) };
      return [
        { ...base, kind: 'RETURN_INITIATED', audience: 'SENDER', channel: 'EMAIL', data },
        { ...base, kind: 'RETURN_INITIATED', audience: 'RECIPIENT', channel: 'SMS', data },
      ];
    }
    case EVENTS.ShipmentReturnedToSender:
      return [{ ...base, kind: 'RETURNED_TO_SENDER', audience: 'SENDER', channel: 'EMAIL', data: { branchName: text(p.branchName) } }];
    default:
      return [];
  }
}

// ---------------------------------------------------------------- Metin üretimi

export interface RenderContext {
  /** Bildirimlerdeki bağlantıların kök adresi. */
  baseUrl: string;
  /** Alıcının adı; yoksa genel bir hitap kullanılır. */
  recipientName?: string;
  trackingNumber?: string | null;
}

export interface RenderedMessage {
  subject?: string;
  text: string;
  html?: string;
}

const CANCEL_REASONS: Record<string, string> = {
  CUSTOMER_REQUEST: 'Gönderiyi siz iptal ettiniz',
  PAYMENT_TIMEOUT: 'Ödeme süresi dolduğu için',
  PAYMENT_ATTEMPTS_EXHAUSTED: 'Ödeme deneme hakkınız dolduğu için',
  NOT_DROPPED_OFF: 'Paket süresi içinde şubeye getirilmediği için',
};

const lira = (value: unknown): string =>
  typeof value === 'number' ? `${value.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} TL` : '';

const dateTime = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const formatTracking = (value: string): string => (/^KT\d{12}$/.test(value) ? `KT ${value.slice(2, 6)} ${value.slice(6, 10)} ${value.slice(10)}` : value);

export const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

interface Body {
  subject: string;
  lines: string[];
  action?: { label: string; url: string };
}

// E-posta metinleri tür başına tek yerde durur. Bilinmeyen tür genel bir bildirime düşer, gönderim bozulmaz.
function emailBody(kind: string, data: Record<string, unknown>, ctx: RenderContext): Body {
  const no = ctx.trackingNumber ? formatTracking(ctx.trackingNumber) : '';
  const trackingUrl = ctx.trackingNumber ? { label: 'Gönderiyi takip edin', url: `${ctx.baseUrl}/takip/${ctx.trackingNumber}` } : undefined;
  switch (kind) {
    case 'WELCOME':
      return {
        subject: "KargoIz'e hoş geldiniz",
        lines: ['Hesabınız oluşturuldu. Artık gönderi oluşturabilir, ücretini hesaplayabilir ve paketinizi adım adım takip edebilirsiniz.'],
        action: { label: 'Yeni gönderi oluşturun', url: `${ctx.baseUrl}/gonderiler/yeni` },
      };
    case 'SHIPMENT_CREATED': {
      const deadline = dateTime(data.dropOffDeadline);
      return {
        subject: `Gönderiniz oluşturuldu: ${no}`,
        lines: [
          `${no} takip numaralı gönderiniz oluşturuldu (${data.originCity} › ${data.destinationCity}). Ödemeniz alındı.`,
          deadline
            ? `Paketinizi ${deadline} tarihine kadar ${data.originCity} şehrindeki bir şubemize teslim etmeniz gerekir. Aksi hâlde gönderi iptal edilir ve ücretiniz iade edilir.`
            : 'Paketinizi süresi içinde bir şubemize teslim edin.',
        ],
        action: trackingUrl,
      };
    }
    case 'SHIPMENT_CANCELLED': {
      const reason = CANCEL_REASONS[String(data.reason)] ?? 'Gönderi iptal edildi';
      return {
        subject: no ? `Gönderiniz iptal edildi: ${no}` : 'Gönderiniz iptal edildi',
        lines: [`${no ? `${no} takip numaralı gönderiniz` : 'Gönderiniz'} iptal edildi. Neden: ${reason}.`, 'Ödeme yapılmışsa ücret kartınıza iade edilir; iade bildirimi ayrıca gönderilir.'],
      };
    }
    case 'REFUND_ISSUED':
      return {
        subject: 'Ücret iadeniz yapıldı',
        lines: [`${lira(data.amount)} tutarındaki ücret${data.cardLast4 ? ` ${data.cardLast4} ile biten kartınıza` : ' kartınıza'} iade edildi. Bankanıza bağlı olarak tutarın hesabınıza yansıması birkaç gün sürebilir.`],
      };
    case 'ADDITIONAL_CHARGE':
      return {
        subject: `Ölçüm farkı ücreti: ${no}`,
        lines: [
          `${no} takip numaralı paketiniz şubede ölçüldü. Ölçülen değerler beyan ettiğiniz değerlerden büyük çıktığı için ${lira(data.amount)} fark ücreti oluştu.`,
          `Gönderinin güncel toplam tutarı ${lira(data.newTotal)}. Fark ücreti şubede tahsil edildi.`,
        ],
        action: trackingUrl,
      };
    case 'OUT_FOR_DELIVERY':
      return {
        subject: `Paketiniz dağıtıma çıktı: ${no}`,
        lines: [`${no} takip numaralı paketiniz kuryeye teslim edildi ve alıcıya doğru yola çıktı.`, 'Alıcıya, kuryeyi haritada izleyebileceği bir bağlantı SMS ile gönderildi.'],
        action: trackingUrl,
      };
    case 'DELIVERED': {
      const byBranch = data.deliveryType === 'BRANCH';
      const receivedBy = typeof data.receivedBy === 'string' ? data.receivedBy : '';
      return {
        subject: `Paketiniz teslim edildi: ${no}`,
        lines: [`${no} takip numaralı paketiniz ${byBranch ? 'şubede' : 'adreste'} teslim edildi.${receivedBy ? ` Teslim alan: ${receivedBy}.` : ''}`],
        action: trackingUrl,
      };
    }
    case 'DELIVERY_FAILED': {
      const left = Number(data.attemptsLeft ?? 0);
      return {
        subject: `Paketiniz teslim edilemedi: ${no}`,
        lines: [
          `${no} takip numaralı paketiniz teslim edilemedi. Neden: ${data.reasonLabel ?? 'belirtilmedi'}.`,
          left > 0
            ? `Paket ${data.branchName ?? 'şubemizde'} bekliyor. Yeniden dağıtım planlanacak; alıcı dilerse paketi şubeden kimliğiyle de teslim alabilir.`
            : 'Teslimat deneme hakkı doldu; paket iade sürecine alınacak.',
        ],
        action: trackingUrl,
      };
    }
    case 'RETURN_INITIATED':
      return {
        subject: `Paketiniz iade sürecinde: ${no}`,
        lines: [`${no} takip numaralı paketiniz size iade edilmek üzere yola çıkarılıyor. Neden: ${data.reasonLabel ?? 'belirtilmedi'}.`, 'Paket, ilk teslim ettiğiniz şehirdeki şubeye ulaştığında kimliğinizle teslim alabilirsiniz.'],
        action: trackingUrl,
      };
    case 'RETURNED_TO_SENDER':
      return {
        subject: `Paketiniz size iade edildi: ${no}`,
        lines: [`${no} takip numaralı paket${data.branchName ? ` ${data.branchName} şubesinde` : ''} size teslim edildi. İade süreci tamamlandı.`],
        action: trackingUrl,
      };
    default:
      return { subject: 'KargoIz bildirimi', lines: ['Gönderinizle ilgili bir güncelleme var.'] };
  }
}

function smsText(kind: string, data: Record<string, unknown>, ctx: RenderContext): string {
  const no = ctx.trackingNumber ? formatTracking(ctx.trackingNumber) : '';
  switch (kind) {
    case 'OUT_FOR_DELIVERY':
      return `KargoIz: ${no} numaralı kargonuz dağıtıma çıktı. Bugün teslim edilmesi için adreste bulunun.`;
    case 'TRACKING_LINK':
      // Canlı izleme ayrı bir sayfa değil, gönderi takip sayfasının bir parçasıdır; süreli anahtar `k` ile taşınır
      return ctx.trackingNumber
        ? `KargoIz: Kuryenizi canlı izleyin: ${ctx.baseUrl}/takip/${ctx.trackingNumber}?k=${data.token}`
        : `KargoIz: Kuryenizi canlı izleyin: ${ctx.baseUrl}/izle/${data.token}`;
    case 'DELIVERED':
      return `KargoIz: ${no} numaralı kargonuz ${data.deliveryType === 'BRANCH' ? 'şubede' : 'adreste'} teslim edildi.`;
    case 'DELIVERY_FAILED': {
      const left = Number(data.attemptsLeft ?? 0);
      return left > 0
        ? `KargoIz: ${no} numaralı kargonuz teslim edilemedi. Yeniden dağıtılacak; dilerseniz ${data.branchName ?? 'şubemizden'} kimliğinizle teslim alabilirsiniz.`
        : `KargoIz: ${no} numaralı kargonuz teslim edilemedi ve göndericiye iade edilecek.`;
    }
    case 'RETURN_INITIATED':
      return `KargoIz: ${no} numaralı kargonuz göndericiye iade ediliyor.`;
    default:
      return `KargoIz: ${no} numaralı kargonuzla ilgili bir güncelleme var. ${ctx.baseUrl}/takip/${ctx.trackingNumber ?? ''}`.trim();
  }
}

const htmlFrame = (body: Body, greeting: string): string => {
  const paragraphs = body.lines.map((line) => `<p style="margin:0 0 14px">${escapeHtml(line)}</p>`).join('');
  const button = body.action
    ? `<p style="margin:22px 0"><a href="${escapeHtml(body.action.url)}" style="background:#0b2a63;color:#ffffff;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:600;display:inline-block">${escapeHtml(body.action.label)}</a></p>`
    : '';
  return `<!doctype html><html lang="tr"><body style="margin:0;background:#f5f6f8;font-family:Arial,Helvetica,sans-serif;color:#14181f"><div style="max-width:560px;margin:0 auto;padding:24px"><div style="background:#ffffff;border-radius:12px;padding:28px"><p style="margin:0 0 18px;font-size:20px;font-weight:700;color:#0b2a63">KargoIz</p><p style="margin:0 0 14px">${escapeHtml(greeting)}</p>${paragraphs}${button}<p style="margin:22px 0 0;font-size:12px;color:#626a78">Bu ileti otomatik olarak gönderilmiştir.</p></div></div></body></html>`;
};

/** Bir bildirimin kanalına uygun metnini üretir. E-postada kullanıcı kaynaklı tüm değerler HTML'e kaçışlanarak yazılır. */
export function render(kind: string, channel: Channel, data: Record<string, unknown>, ctx: RenderContext): RenderedMessage {
  if (channel === 'SMS') return { text: smsText(kind, data, ctx) };
  const body = emailBody(kind, data, ctx);
  const greeting = ctx.recipientName ? `Merhaba ${ctx.recipientName},` : 'Merhaba,';
  const textLines = [greeting, '', ...body.lines, ...(body.action ? ['', `${body.action.label}: ${body.action.url}`] : []), '', 'KargoIz'];
  return { subject: body.subject, text: textLines.join('\n'), html: htmlFrame(body, greeting) };
}
