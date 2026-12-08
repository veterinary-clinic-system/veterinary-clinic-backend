import { Injectable } from '@nestjs/common';
import { NotificationChannel } from '@/common/enums/notification.enum';
import { NotificationProvider } from './notification-provider.interface';
import { LogNotificationProvider } from './log-notification.provider';

/**
 * Resolves a channel to its provider. `NOTIFICATION_PROVIDER=log` (the default) routes
 * every channel through the console/DB logger regardless of which channel was
 * requested, which is what makes local dev safe-by-default per Section 5.3.
 */
@Injectable()
export class NotificationProviderRegistry {
  constructor(private readonly logProvider: LogNotificationProvider) {}

  // Module cũ (không còn nạp trong AppModule): SMS và Zalo đã bỏ, mọi kênh chỉ ghi log.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  resolve(_channel: NotificationChannel): NotificationProvider {
    return this.logProvider;
  }
}
