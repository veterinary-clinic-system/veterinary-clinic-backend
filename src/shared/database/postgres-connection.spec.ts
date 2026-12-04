import { buildPostgresConnectionOptions, resolveDatabaseSsl } from './postgres-connection';

describe('postgres-connection', () => {
  it('keeps plain local DB_* configuration without forcing SSL', () => {
    expect(
      buildPostgresConnectionOptions({
        host: 'localhost',
        port: '5433',
        username: 'vetclinic',
        password: 'secret',
        database: 'veterinary_clinic',
      }),
    ).toEqual({
      type: 'postgres',
      host: 'localhost',
      port: 5433,
      username: 'vetclinic',
      password: 'secret',
      database: 'veterinary_clinic',
    });
  });

  it('prefers DATABASE_URL over DB_HOST and enables SSL for Neon URLs', () => {
    const url =
      'postgresql://neondb_owner:pass@ep-demo.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';
    const options = buildPostgresConnectionOptions({
      url,
      host: 'postgres',
      port: 5432,
    });

    expect(options).toEqual({
      type: 'postgres',
      url,
      ssl: { rejectUnauthorized: true },
    });
    expect('host' in options).toBe(false);
  });

  it('auto-enables SSL for *.neon.tech hosts even without sslmode query param', () => {
    const neonUrl = 'postgresql://user:pass@ep-demo.ap-southeast-1.aws.neon.tech/neondb';
    expect(resolveDatabaseSsl(undefined, neonUrl)).toEqual({ rejectUnauthorized: true });

    expect(
      buildPostgresConnectionOptions({
        host: 'ep-demo.ap-southeast-1.aws.neon.tech',
        port: 5432,
        username: 'neondb_owner',
        password: 'secret',
        database: 'neondb',
      }),
    ).toMatchObject({
      host: 'ep-demo.ap-southeast-1.aws.neon.tech',
      ssl: { rejectUnauthorized: true },
    });
  });

  it('respects explicit DB_SSL modes', () => {
    const neonUrl = 'postgresql://user:pass@ep-demo.neon.tech/neondb?sslmode=require';
    expect(resolveDatabaseSsl('false', neonUrl)).toBe(false);
    expect(resolveDatabaseSsl('no-verify')).toEqual({ rejectUnauthorized: false });
    expect(resolveDatabaseSsl('true')).toEqual({ rejectUnauthorized: true });
  });
});
