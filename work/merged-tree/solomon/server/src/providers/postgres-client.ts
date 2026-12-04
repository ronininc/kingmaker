// COMPACTION: `pg` is heavy and only needed when a Postgres CONNECTOR is actually used
// (core storage is local SQLite — no Postgres server required to run Solomon). So the
// value import is type-only here and the real driver is loaded LAZILY via dynamic import
// inside the factory — it never touches the boot path or the default bundle.
import type { PoolConfig, QueryResult, QueryResultRow } from 'pg';

// `queryMode: 'extended'` is honoured by pg at runtime (one statement per message) but is
// not in @types/pg, so it is declared here.
export interface PostgresQueryConfig {
  text: string;
  values?: unknown[];
  queryMode?: 'extended';
}

// A single checked-out connection, needed so BEGIN / query / ROLLBACK share one session.
export interface PostgresClient {
  query<T extends QueryResultRow = QueryResultRow>(query: string | PostgresQueryConfig): Promise<QueryResult<T>>;
  release(): void;
}

export interface PostgresQueryable {
  query<T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<T>>;
  connect(): Promise<PostgresClient>;
  end(): Promise<void>;
}

type PoolFactory = (config: PoolConfig) => PostgresQueryable | Promise<PostgresQueryable>;
const DEFAULT_POOL_FACTORY: PoolFactory = async (config) => {
  const { Pool } = await import('pg');
  return new Pool(config);
};
const FACTORY_KEY = '__SOLOMON_POSTGRES_POOL_FACTORY__';

function globalState(): typeof globalThis & { [FACTORY_KEY]?: PoolFactory } {
  return globalThis as typeof globalThis & { [FACTORY_KEY]?: PoolFactory };
}

export async function createPostgresPool(config: PoolConfig): Promise<PostgresQueryable> {
  return (globalState()[FACTORY_KEY] ?? DEFAULT_POOL_FACTORY)(config);
}

export function setPostgresPoolFactory(factory: PoolFactory): void {
  globalState()[FACTORY_KEY] = factory;
}

export function resetPostgresPoolFactory(): void {
  delete globalState()[FACTORY_KEY];
}

