import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';

export type DatabaseSslOption = boolean | { rejectUnauthorized: boolean };

export interface PostgresEnvInput {
  url?: string;
  host?: string;
  port?: number | string;
  username?: string;
  password?: string;
  database?: string;
  ssl?: string;
}

export function resolveDatabaseSsl(
  rawSsl?: string,
  databaseUrl?: string,
): DatabaseSslOption | undefined {
  const explicit = rawSsl?.trim().toLowerCase();
  if (explicit) {
    if (explicit === 'false' || explicit === '0' || explicit === 'disable') {
      return false;
    }
    if (explicit === 'no-verify') {
      return { rejectUnauthorized: false };
    }
    if (
      explicit === 'true' ||
      explicit === '1' ||
      explicit === 'require' ||
      explicit === 'verify-ca' ||
      explicit === 'verify-full'
    ) {
      return { rejectUnauthorized: true };
    }
  }

  if (!databaseUrl) {
    return undefined;
  }

  try {
    const parsed = new URL(databaseUrl);
    const sslMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
    if (sslMode === 'disable') return false;
    if (sslMode === 'no-verify') return { rejectUnauthorized: false };
    if (
      sslMode === 'require' ||
      sslMode === 'verify-ca' ||
      sslMode === 'verify-full' ||
      sslMode === 'prefer'
    ) {
      return { rejectUnauthorized: true };
    }
    if (parsed.hostname.endsWith('.neon.tech')) {
      return { rejectUnauthorized: true };
    }
  } catch {
    // URL không hợp lệ sẽ bị chặn ở bước env validation.
  }

  return undefined;
}

export function buildPostgresConnectionOptions(
  input: PostgresEnvInput,
): Pick<
  PostgresConnectionOptions,
  'type' | 'url' | 'host' | 'port' | 'username' | 'password' | 'database' | 'ssl'
> {
  const url = input.url?.trim() || undefined;
  const ssl = resolveDatabaseSsl(input.ssl, url);

  if (url) {
    return {
      type: 'postgres',
      url,
      ...(ssl !== undefined ? { ssl } : {}),
    };
  }

  const host = input.host?.trim() || 'localhost';
  const defaultSsl = host.endsWith('.neon.tech') ? { rejectUnauthorized: true } : undefined;
  const resolvedSsl = ssl ?? defaultSsl;
  const rawPort = input.port ?? '5432';
  const port = typeof rawPort === 'number' ? rawPort : parseInt(rawPort, 10);

  return {
    type: 'postgres',
    host,
    port,
    username: input.username ?? 'vetclinic',
    password: input.password ?? 'vetclinic',
    database: input.database ?? 'veterinary_clinic',
    ...(resolvedSsl !== undefined ? { ssl: resolvedSsl } : {}),
  };
}
