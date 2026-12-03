import { DEFAULT_CACHE_OWNERS } from '../../api/tools.schema.mjs';

export class SqlService {
  constructor({ runtime, dataService }) {
    this.runtime = runtime;
    this.dataService = dataService;
  }

  async query({
    root = this.runtime.cwd(), query, owners, seed = null, upLevels = null, expandDepth = null, maxFiles = null, noCache = null,
  }) {
    if (!query) throw new TypeError('sql.query requires query.');
    const resolved = owners ?? [...DEFAULT_CACHE_OWNERS];
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root, owners: resolved });
    return this.dataService.withProjectionSession({
      root,
      owners: resolved,
      seed,
      upLevels,
      expandDepth,
      maxFiles,
      noCache,
      callback: (session) => {
        session.assertOwnersLoaded();
        this.runtime.auditEvent('ctx.sql.start', { sql: query });
        const rows = session.sql({ sql: query });
        this.runtime.auditEvent('ctx.sql.end', { sql: query, row_count: rows.length });
        const local = session.localScope?.();
        return {
          object: 'SqlResult',
          module: 'sql',
          status: 'ok',
          rowCount: rows.length,
          rows,
          ...(local ? { local } : {}),
        };
      },
    });
  }
}
