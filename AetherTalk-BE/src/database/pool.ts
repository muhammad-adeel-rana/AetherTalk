import pg from 'pg';

export type Pool = pg.Pool;
export const createPool = (connectionString: string): Pool => new pg.Pool({
  connectionString,
  max: 10,
  connectionTimeoutMillis: 5_000,
});
