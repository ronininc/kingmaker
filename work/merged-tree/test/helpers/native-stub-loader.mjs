// test/helpers/native-stub-loader.mjs — a resolve hook that stubs the two native packages the
// sovereign-knowledge-base module imports at its top level (@lancedb/lancedb, @duckdb/node-api).
// This tree carries no node_modules, and the functions under test (the Ollama embedding provider)
// never touch LanceDB or DuckDB — those are only reached inside store functions the tests do not
// call. The stubs throw if actually invoked, so a test that drifts into a store path fails loudly
// instead of silently passing against a fake.
const STUBS = new Map([
  ['@lancedb/lancedb', 'export async function connect() { throw new Error("lancedb is stubbed in this test"); }\nexport default {};'],
  ['@duckdb/node-api', 'export class DuckDBInstance { static async create() { throw new Error("duckdb is stubbed in this test"); } }\nexport default {};'],
]);

export async function resolve(specifier, context, next) {
  if (STUBS.has(specifier)) {
    return { url: `data:text/javascript,${encodeURIComponent(STUBS.get(specifier))}`, shortCircuit: true };
  }
  return next(specifier, context);
}
