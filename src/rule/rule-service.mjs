/**
 * RuleService - 提供 rule module 的 API
 */

export class RuleService {
  constructor({ runtime, dataService }) {
    this.runtime = runtime;
    this.dataService = dataService;
  }

  async queryRules({ root }) {
    this.runtime.assertValidProjectRoot(root);
    return this.dataService.withProjectionSession({
      root,
      owners: ['rules'],
      callback: (session) => {
        const rows = session.query({
          sql: `SELECT name,
                       json_extract(structure, '$.path') AS path,
                       json_extract(structure, '$.root_id') AS root_id,
                       json_extract(structure, '$.sections') AS sections,
                       substr(json_extract(structure, '$.content'), 1, 1000) AS content
                FROM nodes
                WHERE json_extract(structure, '$.kind') = 'rule'
                ORDER BY name`,
        });
        return {
          object: 'RuleResult',
          module: 'rule',
          source: 'rules',
          status: 'ok',
          count: rows.length,
          rules: rows.map((row) => ({
            name: row.name,
            path: row.path ?? null,
            root_id: row.root_id ?? null,
            ...(row.sections ? { sections: JSON.parse(row.sections) } : {}),
            ...(row.content ? { content: row.content } : {}),
          })),
          cache: session.cacheReceipt(),
        };
      },
    });
  }

  async read({ root = this.runtime.cwd() } = {}) {
    return this.queryRules({ root });
  }
}
