import 'reflect-metadata';
import { validateEnv } from './env.validation';

const validConfig = {
  PORT: '3000',
  DB_HOST: 'localhost',
  DB_PORT: '5432',
  DB_USERNAME: 'vetclinic',
  DB_PASSWORD: 'secret',
  DB_DATABASE: 'vetclinic',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  JWT_ACCESS_SECRET: 'access-secret-at-least-32-characters-long',
  JWT_REFRESH_SECRET: 'refresh-secret-at-least-32-characters-long',
  AI_SERVICE_BASE_URL: 'http://localhost:8000',
  AI_SERVICE_TOKEN: 'ai-secret',
};

describe('validateEnv', () => {
  it('accepts configuration without optional SePay integration', () => {
    expect(() => validateEnv(validConfig)).not.toThrow();
  });

  it('rejects a partially configured SePay integration', () => {
    expect(() => validateEnv({ ...validConfig, SEPAY_ACCOUNT_NUMBER: '0123456789' })).toThrow(
      'Invalid environment configuration',
    );
  });

  it('accepts a complete SePay integration', () => {
    expect(() =>
      validateEnv({
        ...validConfig,
        SEPAY_ACCOUNT_NUMBER: '0123456789',
        SEPAY_BANK_CODE: 'VCB',
        SEPAY_API_KEY: 'webhook-secret',
        SEPAY_QR_ENDPOINT: 'https://vietqr.app/img',
      }),
    ).not.toThrow();
  });

  it('rejects weak or reused JWT secrets', () => {
    expect(() => validateEnv({ ...validConfig, JWT_ACCESS_SECRET: 'too-short' })).toThrow(
      'Invalid environment configuration',
    );
    expect(() =>
      validateEnv({
        ...validConfig,
        JWT_REFRESH_SECRET: validConfig.JWT_ACCESS_SECRET,
      }),
    ).toThrow('JWT secrets must be different');
  });

  it('rejects an invalid Swagger switch', () => {
    expect(() => validateEnv({ ...validConfig, ENABLE_SWAGGER: 'yes' })).toThrow(
      'Invalid environment configuration',
    );
  });

  it('validates optional CALL_ACTION_SECRET when provided', () => {
    expect(() => validateEnv({ ...validConfig, CALL_ACTION_SECRET: '' })).not.toThrow();
    expect(() =>
      validateEnv({
        ...validConfig,
        CALL_ACTION_SECRET: 'call-action-secret-at-least-32-characters',
      }),
    ).not.toThrow();
    expect(() => validateEnv({ ...validConfig, CALL_ACTION_SECRET: 'too-short' })).toThrow(
      'Invalid environment configuration',
    );
  });

  it('accepts Neon DATABASE_URL without individual DB_* vars and validates R2 S3_ENDPOINT', () => {
    const { DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_DATABASE, ...rest } = validConfig;
    void DB_HOST;
    void DB_PORT;
    void DB_USERNAME;
    void DB_PASSWORD;
    void DB_DATABASE;

    expect(() =>
      validateEnv({
        ...rest,
        DATABASE_URL: 'postgresql://neondb_owner:pass@ep-demo.neon.tech/neondb?sslmode=require',
        DB_SSL: 'require',
        S3_ENDPOINT: 'https://account123.r2.cloudflarestorage.com',
        S3_FORCE_PATH_STYLE: 'false',
        S3_PUBLIC_BASE_URL: 'https://media.example.com',
      }),
    ).not.toThrow();

    expect(() =>
      validateEnv({
        ...rest,
        DATABASE_URL: 'mysql://invalid',
      }),
    ).toThrow('Invalid environment configuration');

    expect(() =>
      validateEnv({
        ...validConfig,
        S3_ENDPOINT: 'not-a-url',
      }),
    ).toThrow('Invalid environment configuration');
  });

  describe('SePay production guards (BUG-10b)', () => {
    const prodConfig = {
      ...validConfig,
      NODE_ENV: 'production',
    };

    const validProdSepay = {
      ...prodConfig,
      PAYMENT_PROVIDER: 'sepay',
      SEPAY_ACCOUNT_NUMBER: '19036812345019',
      SEPAY_BANK_CODE: 'TCB',
      SEPAY_API_KEY: '9f8e7d6c5b4a3210fedcba9876543210',
    };

    it('chấp nhận cấu hình production với PAYMENT_PROVIDER=manual khi không khai báo SePay', () => {
      expect(() => validateEnv({ ...prodConfig, PAYMENT_PROVIDER: 'manual' })).not.toThrow();
    });

    it('chấp nhận cấu hình production với số tài khoản Techcombank 3693299999 và API key thật (FIX-10)', () => {
      expect(() =>
        validateEnv({
          ...validProdSepay,
          SEPAY_ACCOUNT_NUMBER: '3693299999',
          SEPAY_BANK_CODE: 'TCB',
          SEPAY_QR_ENDPOINT: 'https://qr.sepay.vn/img',
        }),
      ).not.toThrow();
    });

    it('chấp nhận cấu hình production với số tài khoản và API key SePay thật', () => {
      expect(() => validateEnv(validProdSepay)).not.toThrow();
    });

    it('chặn khởi động production khi PAYMENT_PROVIDER=sepay nhưng thiếu cấu hình SePay', () => {
      expect(() => validateEnv({ ...prodConfig, PAYMENT_PROVIDER: 'sepay' })).toThrow(
        /PAYMENT_PROVIDER=sepay/,
      );
    });

    it.each([
      '0000000001',
      '00001',
      '0000000000',
      '1111111111',
      '0123456789',
      '1234567890',
      'YOUR_BANK_ACCOUNT_NUMBER',
      'your_bank_account_number',
      'placeholder-account',
      'dummy_12345',
      'test_account',
      'demo-999',
      'CHANGE_ME',
      'replace_me',
    ])(
      'chặn khởi động production khi SEPAY_ACCOUNT_NUMBER là giá trị mẫu: %s',
      (placeholderAccount) => {
        expect(() =>
          validateEnv({
            ...validProdSepay,
            SEPAY_ACCOUNT_NUMBER: placeholderAccount,
          }),
        ).toThrow(/SEPAY_ACCOUNT_NUMBER/);
      },
    );

    it.each([
      'GENERATE_A_LONG_RANDOM_WEBHOOK_KEY',
      'placeholder-secret',
      'dummy-webhook-key',
      'test-webhook-key',
      'demo-api-key',
      'CHANGE_ME',
      'REPLACE_ME',
      '0000000001',
      'aaaaaaaaaa',
    ])('chặn khởi động production khi SEPAY_API_KEY là giá trị mẫu: %s', (placeholderApiKey) => {
      expect(() =>
        validateEnv({
          ...validProdSepay,
          SEPAY_API_KEY: placeholderApiKey,
        }),
      ).toThrow(/SEPAY_API_KEY/);
    });

    it('vẫn cho phép số tài khoản mẫu trên môi trường non-production (development/test)', () => {
      expect(() =>
        validateEnv({
          ...validConfig,
          NODE_ENV: 'development',
          PAYMENT_PROVIDER: 'sepay',
          SEPAY_ACCOUNT_NUMBER: '0000000001',
          SEPAY_BANK_CODE: 'MB',
          SEPAY_API_KEY: 'test-webhook-key',
        }),
      ).not.toThrow();
    });
  });
});
