import { registerAs } from '@nestjs/config';

export default registerAs('notification', () => ({
  provider: process.env.NOTIFICATION_PROVIDER ?? 'log',
  /** Không bắt buộc: chỉ cần khi bật "Enhanced Security for Push" trên Expo. */
  expoAccessToken: process.env.EXPO_ACCESS_TOKEN,
  reminderLeadHours: parseInt(process.env.APPOINTMENT_REMINDER_LEAD_HOURS ?? '24', 10),
}));
