import { plainToInstance, Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateIf,
  validateSync,
} from 'class-validator';
import {
  isPlaceholderSepayAccountNumber,
  isPlaceholderSepayApiKey,
} from './sepay-config.validator';

class EnvironmentVariables {
  @IsIn(['development', 'production', 'test'])
  @IsOptional()
  NODE_ENV: string;

  @IsIn(['true', 'false'])
  @IsOptional()
  ENABLE_SWAGGER: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  })
  @IsString()
  @Matches(/^postgres(?:ql)?:\/\/\S+$/, {
    message: 'DATABASE_URL must start with postgres:// or postgresql://',
  })
  DATABASE_URL: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  })
  @IsString()
  @Matches(/^postgres(?:ql)?:\/\/\S+$/, {
    message: 'DATABASE_URL_UNPOOLED must start with postgres:// or postgresql://',
  })
  DATABASE_URL_UNPOOLED: string;

  @ValidateIf((environment: EnvironmentVariables) => !environment.DATABASE_URL)
  @IsString()
  DB_HOST: string;

  @ValidateIf((environment: EnvironmentVariables) => !environment.DATABASE_URL)
  @IsInt()
  DB_PORT: number;

  @ValidateIf((environment: EnvironmentVariables) => !environment.DATABASE_URL)
  @IsString()
  DB_USERNAME: string;

  @ValidateIf((environment: EnvironmentVariables) => !environment.DATABASE_URL)
  @IsString()
  DB_PASSWORD: string;

  @ValidateIf((environment: EnvironmentVariables) => !environment.DATABASE_URL)
  @IsString()
  DB_DATABASE: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim().toLowerCase();
    return trimmed === '' ? undefined : trimmed;
  })
  @IsIn(['true', 'false', 'require', 'no-verify', 'verify-ca', 'verify-full', 'disable'])
  DB_SSL: string;

  @IsOptional()
  @IsString()
  @Matches(/^rediss?:\/\/\S+$/, {
    message: 'REDIS_URL must start with redis:// or rediss://',
  })
  REDIS_URL: string;

  @ValidateIf((environment: EnvironmentVariables) => !environment.REDIS_URL)
  @IsString()
  REDIS_HOST: string;

  @ValidateIf((environment: EnvironmentVariables) => !environment.REDIS_URL)
  @IsInt()
  @Min(1)
  @Max(65535)
  REDIS_PORT: number;

  @IsString()
  @MinLength(32)
  JWT_ACCESS_SECRET: string;

  @IsString()
  @MinLength(32)
  JWT_REFRESH_SECRET: string;

  @IsString()
  AI_SERVICE_BASE_URL: string;

  @IsString()
  AI_SERVICE_TOKEN: string;

  @IsIn(['http', 'stub'])
  @IsOptional()
  AI_PROVIDER: string;

  @IsString()
  @IsOptional()
  S3_BUCKET: string;

  @IsString()
  @IsOptional()
  S3_REGION: string;

  @IsUrl({ require_tld: false, protocols: ['https', 'http'], require_protocol: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  S3_ENDPOINT: string;

  @IsIn(['true', 'false'])
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim().toLowerCase();
    return trimmed === '' ? undefined : trimmed;
  })
  S3_FORCE_PATH_STYLE: string;

  @IsUrl({ require_tld: false, protocols: ['https', 'http'], require_protocol: true })
  @IsOptional()
  // Để trống (máy dev, CI) = chưa cấu hình S3, không phải URL sai.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  S3_PUBLIC_BASE_URL: string;

  @IsString()
  @IsOptional()
  S3_KEY_PREFIX: string;

  @IsIn(['manual', 'vnpay', 'sepay'])
  @IsOptional()
  PAYMENT_PROVIDER: string;

  @IsOptional()
  @IsString()
  REPORT_TIMEZONE: string;

  @ValidateIf(
    (environment: EnvironmentVariables) =>
      !!(
        environment.SEPAY_ACCOUNT_NUMBER ||
        environment.SEPAY_BANK_CODE ||
        environment.SEPAY_API_KEY
      ),
  )
  @IsString()
  @Matches(/\S/)
  SEPAY_ACCOUNT_NUMBER: string;

  @ValidateIf(
    (environment: EnvironmentVariables) =>
      !!(
        environment.SEPAY_ACCOUNT_NUMBER ||
        environment.SEPAY_BANK_CODE ||
        environment.SEPAY_API_KEY
      ),
  )
  @IsString()
  @Matches(/\S/)
  SEPAY_BANK_CODE: string;

  @ValidateIf(
    (environment: EnvironmentVariables) =>
      !!(
        environment.SEPAY_ACCOUNT_NUMBER ||
        environment.SEPAY_BANK_CODE ||
        environment.SEPAY_API_KEY
      ),
  )
  @IsString()
  @Matches(/\S/)
  SEPAY_API_KEY: string;

  @IsOptional()
  @IsString()
  @Matches(/^https?:\/\/\S+$/, { message: 'SEPAY_QR_ENDPOINT must be an HTTP(S) URL' })
  SEPAY_QR_ENDPOINT: string;

  @IsOptional()
  @IsString()
  WEBRTC_STUN_URLS: string;

  // Chuỗi rỗng (chép nguyên webrtc.env.example) nghĩa là chưa dùng TURN.
  @ValidateIf((environment: EnvironmentVariables) => !!environment.WEBRTC_TURN_URLS)
  @IsString()
  @Matches(/^(turns?:\S+)(,\s*turns?:\S+)*$/, {
    message: 'WEBRTC_TURN_URLS must be a comma-separated list of turn:/turns: URLs',
  })
  WEBRTC_TURN_URLS: string;

  @ValidateIf((environment: EnvironmentVariables) => !!environment.WEBRTC_TURN_URLS)
  @IsString()
  @Matches(/\S/)
  WEBRTC_TURN_USERNAME: string;

  @ValidateIf((environment: EnvironmentVariables) => !!environment.WEBRTC_TURN_URLS)
  @IsString()
  @Matches(/\S/)
  WEBRTC_TURN_CREDENTIAL: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @IsString()
  @MinLength(32)
  CALL_ACTION_SECRET: string;
}

export function validateEnv(config: Record<string, unknown>) {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });

  if (errors.length > 0) {
    throw new Error(`Invalid environment configuration:\n${errors.toString()}`);
  }

  if (validated.JWT_ACCESS_SECRET === validated.JWT_REFRESH_SECRET) {
    throw new Error('Invalid environment configuration:\nJWT secrets must be different');
  }

  if (validated.NODE_ENV === 'production') {
    if (validated.PAYMENT_PROVIDER === 'sepay') {
      const missingSepayVars = (
        ['SEPAY_ACCOUNT_NUMBER', 'SEPAY_BANK_CODE', 'SEPAY_API_KEY'] as const
      ).filter((key) => !validated[key]?.trim());

      if (missingSepayVars.length > 0) {
        throw new Error(
          `Invalid environment configuration:\nPAYMENT_PROVIDER=sepay trên production yêu cầu cấu hình đầy đủ: ${missingSepayVars.join(', ')}`,
        );
      }
    }

    if (isPlaceholderSepayAccountNumber(validated.SEPAY_ACCOUNT_NUMBER)) {
      throw new Error(
        'Invalid environment configuration:\nSEPAY_ACCOUNT_NUMBER không được dùng giá trị mẫu trên production',
      );
    }

    if (isPlaceholderSepayApiKey(validated.SEPAY_API_KEY)) {
      throw new Error(
        'Invalid environment configuration:\nSEPAY_API_KEY không được dùng giá trị mẫu trên production',
      );
    }
  }

  return validated;
}
