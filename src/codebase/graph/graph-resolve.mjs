// Query-local callable and edge projections; canonical endpoint identity stays in SQL.
export const CALLABLE_CTES = `callables AS MATERIALIZED (
  SELECT n.node_key, n.name AS node_name, n.node_kind, n.structure, n.behavior,
         json_extract(n.structure, '$.path') AS file_path,
         coalesce(json_extract(n.structure, '$.displayName'), json_extract(n.structure, '$.path')) AS owner_name,
         j.path AS parent_path, j.value AS contract,
         n.name || '#behavior' || substr(replace(j.fullkey, '"', ''), 2) AS address,
         json_extract(j.value, '$.displayName') AS display_name,
         json_extract(j.value, '$.line') AS line,
         coalesce(json_extract(j.value, '$.kind'),
           CASE WHEN n.node_kind = 'class' THEN 'method' ELSE 'function' END) AS kind
  FROM node_rows n, json_tree(n.behavior) j
  WHERE j.type = 'object'
    AND json_type(CASE WHEN j.type = 'object' THEN j.value ELSE '{}' END, '$.calls') = 'object'
    AND json_type(CASE WHEN j.type = 'object' THEN j.value ELSE '{}' END, '$.displayName') = 'text'
)`;

export const CALL_EDGE_CTES = `${CALLABLE_CTES}, call_edges AS MATERIALIZED (
  SELECT s.address AS source_address, s.node_key AS source_node,
         s.owner_name AS source_owner, s.display_name AS source_display, s.kind AS source_kind,
         s.file_path AS source_file, json_extract(c.value, '$.line') AS line,
         json_extract(c.value, '$.callee') AS callee,
         t.address AS target_address, t.node_key AS target_node,
         t.owner_name AS target_owner, t.display_name AS target_display,
         t.file_path AS target_file, t.kind AS target_kind,
         CASE WHEN t.address IS NOT NULL THEN 'resolved' ELSE 'unresolved' END AS resolution
  FROM callables s
  JOIN json_each(s.contract, '$.calls') c
  JOIN edge_rows e ON e.source_node_key = s.node_key
    AND e.source_path = s.address || '.calls.' || c.key AND e.edge_kind = 'calls'
  LEFT JOIN callables t ON t.node_key = e.target_node_key AND t.address = e.target_path
)`;

function nodeResult(row) {
  const structure = GraphResolver.parseJson(row.structure);
  return {
    name: row.name ?? row.node_name,
    nodeKey: row.node_key,
    kind: row.node_kind,
    displayName: structure.displayName ?? structure.path,
    file: structure.path,
    line: structure.line ?? null,
    structure,
    behavior: GraphResolver.parseJson(row.behavior),
  };
}

function unique(rows, symbol) {
  if (rows.length > 1) {
    throw Object.assign(new Error(`Ambiguous symbol: ${symbol}. Use a canonical address or file-qualified symbol.`), {
      code: 'SYMBOL_AMBIGUOUS',
    });
  }
  return rows[0] ?? null;
}

export const GraphResolver = Object.freeze({
  resolveSymbol({ session, symbol }) {
    const separator = symbol.indexOf('::');
    const file = separator < 0 ? null : symbol.slice(0, separator);
    const member = separator < 0 ? symbol : symbol.slice(separator + 2);
    // A canonical node or exact file/object is distinct from a member lookup.
    const nodes = session.query({
      sql: `SELECT node_key, name, node_kind, structure, behavior FROM node_rows
            WHERE node_kind IN ('class', 'struct', 'enum', 'trait', 'union', 'file')
              AND (? IS NULL OR file_path = ?)
              AND (name = ? OR json_extract(structure, '$.displayName') = ?
                OR json_extract(structure, '$.path') = ? AND node_kind = 'file')
            ORDER BY name LIMIT 2`,
      params: [file, file, member, member, member],
    });
    if (nodes.length) return nodeResult(unique(nodes, symbol));
    const rows = session.query({
      sql: `WITH ${CALLABLE_CTES}
            SELECT * FROM callables
            WHERE address = ? OR (
              (? IS NULL OR file_path = ?)
              AND parent_path IN ('$.methods', '$.functions')
              AND (owner_name || '.' || display_name = ?
                OR node_kind = 'file' AND display_name = ?))
            ORDER BY address LIMIT 2`,
      params: [symbol, file, file, member, member],
    });
    const row = unique(rows, symbol);
    if (row) {
      const parentNode = nodeResult(row);
      return {
        name: row.address,
        address: row.address,
        nodeKey: row.node_key,
        kind: row.kind,
        displayName: `${parentNode.displayName}.${row.display_name}`,
        file: row.file_path,
        line: row.line,
        method: this.parseJson(row.contract),
        parentNode,
      };
    }
    return this.resolveFileNode({ session, filePath: symbol });
  },

  resolveFileNode({ session, filePath }) {
    if (!filePath) return null;
    const exact = session.query({
      sql: `SELECT node_key, name, node_kind, structure, behavior FROM node_rows
            WHERE node_kind = 'file' AND json_extract(structure, '$.path') = ?
            ORDER BY name LIMIT 2`,
      params: [filePath],
    });
    if (exact.length) return nodeResult(unique(exact, filePath));
    const rows = session.query({
      sql: `SELECT node_key, name, node_kind, structure, behavior FROM node_rows
            WHERE node_kind = 'file' AND substr(json_extract(structure, '$.path'), -length(?)) = ?
            ORDER BY name LIMIT 2`,
      params: [`/${filePath}`, `/${filePath}`],
    });
    const row = unique(rows, filePath);
    return row ? nodeResult(row) : null;
  },

  resolveNodeByName({ session, name }) {
    if (!name) return null;
    const rows = session.query({
      sql: 'SELECT node_key, name, node_kind, structure, behavior FROM node_rows WHERE name = ? LIMIT 2',
      params: [name],
    });
    const row = unique(rows, name);
    return row ? nodeResult(row) : null;
  },

  parseJson(value) {
    if (!value || typeof value !== 'string') return value ?? {};
    return JSON.parse(value);
  },

  createMessage({
    depth, direction, symbol, kind, file, line, ...extra
  }) {
    const message = {
      depth, direction, symbol, kind, file,
    };
    if (line !== null && line !== undefined) message.line = line;
    for (const [key, value] of Object.entries(extra)) {
      if (value !== null && value !== undefined) message[key] = value;
    }
    return message;
  },

  createResult({
    flow, focus, messages, ...evidence
  }) {
    return {
      object: 'GraphFlow', flow, focus, messages, ...evidence,
    };
  },
});
