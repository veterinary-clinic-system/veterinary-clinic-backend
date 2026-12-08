import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotificationChannel } from '@/shared/common/enums/notification.enum';
import { NotificationProvider } from '@/modules/notification/application/ports/notification.port';
import { EmailNotificationProvider } from './email-notification.provider';
import { LogNotificationProvider } from './log-notification.provider';
import { PushNotificationProvider } from './push-notification.provider';
import { SmsNotificationProvider } from './sms-notification.provider';

/**
 * `NOTIFICATION_PROVIDER=log` (mặc định ở dev): MỌI kênh chỉ ghi log, không gọi nhà cung
 * cấp thật - để chạy thử không làm phiền số điện thoại/hộp thư thật của ai.
 *
 * Mọi giá trị khác: mỗi kênh đi qua nhà cung cấp của chính nó. Kênh nào thiếu cấu hình
 * (chưa có SMTP...) thì nhà cung cấp đó trả `success: false` kèm lý do,
 * và dòng `notifications` nằm ở FAILED. KHÔNG lặng lẽ rơi về log: rơi về log thì dòng
 * thông báo được đánh dấu SENT trong khi khách không nhận được gì - sai cấu hình bị che
 * mất cho tới khi khách phàn nàn.
 */
@Injectable()
export class NotificationProviderRegistry {
  constructor(
    private readonly configService: ConfigService,
    private readonly logProvider: LogNotificationProvider,
    private readonly smsProvider: SmsNotificationProvider,
    private readonly emailProvider: EmailNotificationProvider,
    private readonly pushProvider: PushNotificationProvider,
  ) {}

  isSimulated(): boolean {
    const mode = this.configService.get<string>('notification.provider');
    return mode === 'log' || !mode;
  }

  /** Kênh Zalo đã ngừng hoàn toàn: không bao giờ được coi là gửi được. */
  isConfigured(channel: NotificationChannel): boolean {
    return channel !== NotificationChannel.ZALO;
  }

  resolve(channel: NotificationChannel): NotificationProvider {
    if (channel === NotificationChannel.ZALO) {
      throw new Error('Kênh Zalo đã ngừng sử dụng');
    }
    if (this.isSimulated()) {
      return this.logProvider;
    }

    switch (channel) {
      case NotificationChannel.EMAIL:
        return this.emailProvider;
      case NotificationChannel.PUSH:
        return this.pushProvider;
      case NotificationChannel.SMS:
      default:
        return this.smsProvider;
    }
  }
}
