import 'reflect-metadata';
import 'dotenv/config';
import { DataSource, DataSourceOptions } from 'typeorm';
import * as entities from './entity-registry';
import { buildPostgresConnectionOptions } from './postgres-connection';

export const dataSourceOptions: DataSourceOptions = {
  ...buildPostgresConnectionOptions({
    // Migration / seed ưu tiên kết nối trực tiếp (unpooled) theo khuyến nghị của Neon.
    url: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    username: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_DATABASE,
    ssl: process.env.DB_SSL,
  }),
  entities: Object.values(entities),
  migrations: [__dirname + '/migrations/*{.ts,.js}'],
  synchronize: false,
  logging: process.env.DB_LOGGING === 'true',
};

export default new DataSource(dataSourceOptions);
