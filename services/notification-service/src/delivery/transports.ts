import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, Transporter } from 'nodemailer';
import { NOTIFICATION_CONFIG, NotificationConfig } from '../config';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface SmsMessage {
  to: string;
  text: string;
}

export const MAILER = Symbol('MAILER');
export const SMS_GATEWAY = Symbol('SMS_GATEWAY');

/** E-posta gönderen bileşenin portu. Testlerde bellekte çalışan bir sahte bağlanır. */
export interface Mailer {
  send(message: EmailMessage): Promise<void>;
}

/** SMS gönderen bileşenin portu. */
export interface SmsGateway {
  send(message: SmsMessage): Promise<void>;
}

/** E-postalar yerel test sunucusuna (Mailpit) gönderilir; gerçek bir alıcıya ulaşmaz. */
@Injectable()
export class SmtpMailer implements Mailer {
  private readonly transporter: Transporter;

  constructor(@Inject(NOTIFICATION_CONFIG) private readonly config: NotificationConfig) {
    this.transporter = createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: false,
      ignoreTLS: true,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10_000,
    });
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transporter.sendMail({ from: this.config.smtp.from, ...message });
  }
}

/** SMS sağlayıcısı simülasyonu: mesaj yalnızca günlüğe yazılır, bildirim kaydı arayüzden izlenir. */
@Injectable()
export class SimulatedSmsGateway implements SmsGateway {
  private readonly logger = new Logger('SmsGateway');

  async send(message: SmsMessage): Promise<void> {
    this.logger.log(`SMS (simülasyon) -> ${maskPhone(message.to)}: ${message.text}`);
  }
}

/** Telefon numarasının orta hanelerini gizler: 0555 *** ** 33. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '***';
  const local = digits.startsWith('90') && digits.length === 12 ? `0${digits.slice(2)}` : digits;
  return `${local.slice(0, 4)} *** ** ${local.slice(-2)}`;
}
