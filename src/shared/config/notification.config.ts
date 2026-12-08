import { registerAs } from '@nestjs/config';

export default registerAs('notification', () => ({
  provider: process.env.NOTIFICATION_PROVIDER ?? 'log',
  email: {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT ?? '587', 10),
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
    from: process.env.SMTP_FROM ?? 'Phòng khám thú y <no-reply@vetclinic.local>',
  },
  reminderLeadHours: parseInt(process.env.APPOINTMENT_REMINDER_LEAD_HOURS ?? '24', 10),
}));
