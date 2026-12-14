import { Module } from '@nestjs/common';
import { loadNotificationConfig, NOTIFICATION_CONFIG } from './config';
import { MAILER, SimulatedSmsGateway, SMS_GATEWAY, SmtpMailer } from './delivery/transports';
import { NotificationController } from './notifications/notification.controller';
import { NotificationService } from './notifications/notification.service';
import { NotificationStatsController } from './notifications/stats.controller';
import { NotificationStatsService } from './notifications/stats.service';

/** Servisin iş mantığı. Kafka tüketicisi ve gönderim döngüsü AppModule'de bağlanır. */
@Module({
  controllers: [NotificationController, NotificationStatsController],
  providers: [
    { provide: NOTIFICATION_CONFIG, useFactory: loadNotificationConfig },
    { provide: MAILER, useClass: SmtpMailer },
    { provide: SMS_GATEWAY, useClass: SimulatedSmsGateway },
    NotificationService,
    NotificationStatsService,
  ],
  exports: [NotificationService, NOTIFICATION_CONFIG],
})
export class NotificationModule {}
