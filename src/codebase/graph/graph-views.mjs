import { CALL_EDGE_CTES, GraphResolver } from './graph-resolve.mjs';

const SEQ_MAX_DEPTH = 16;
const SEQ_MAX_STATES = 1000;

// Codebase-local views of the same scoped SQL projection, with no graph owner.
export class GraphViews {
  constructor({ runtime, dataService }) {
    this.runtime = runtime;
    this.dataService = dataService;
  }

  async getStructure({
    root = this.runtime.cwd(), symbol, depth, ...localOpts
  }) {
    return this.#dispatch(root, symbol, localOpts, (session, resolved) => GraphViews.#projectContain({ session, resolved, depth }));
  }

  async findCallers({
    root = this.runtime.cwd(), symbol, ...localOpts
  }) {
    return this.#dispatch(root, symbol, localOpts, (session, resolved) => GraphViews.#projectCalls({ session, resolved, direction: 'in' }));
  }

  async findCallees({
    root = this.runtime.cwd(), symbol, ...localOpts
  }) {
    return this.#dispatch(root, symbol, localOpts, (session, resolved) => GraphViews.#projectCalls({ session, resolved, direction: 'out' }));
  }

  async getDependencies({
    root = this.runtime.cwd(), symbol, ...localOpts
  }) {
    return this.#dispatch(root, symbol, localOpts, (session, resolved) => GraphViews.#projectDeps({ session, resolved, direction: 'out' }));
  }

  async getDependents({
    root = this.runtime.cwd(), symbol, ...localOpts
  }) {
    return this.#dispatch(root, symbol, localOpts, (session, resolved) => GraphViews.#projectDeps({ session, resolved, direction: 'in' }));
  }

  async getDataFlow({
    root = this.runtime.cwd(), symbol, ...localOpts
  }) {
    return this.#dispatch(root, symbol, localOpts, (_session, resolved) => GraphViews.#projectData({ resolved }));
  }

  async findCallPath({
    root = this.runtime.cwd(), from, to, ...localOpts
  }) {
    return this.#withSession(root, localOpts, (session) => {
      const src = GraphViews.#resolve(session, from);
      const tgt = GraphViews.#resolve(session, to);
      return GraphViews.#withLocalScope(session, GraphViews.#projectCallPath({ session, src, tgt }));
    });
  }

  static #selfMessage(resolved, extra = {}) {
    return GraphResolver.createMessage({
      depth: 0,
      direction: 'self',
      symbol: resolved.displayName,
      kind: resolved.kind,
      file: resolved.file,
      line: resolved.line,
      ...extra,
    });
  }

  static #appendImports(messages, imports = {}, filePath, direction) {
    for (const [, imp] of Object.entries(imports)) {
      messages.push(GraphResolver.createMessage({
        depth: 1,
        direction,
        symbol: imp.module,
        kind: 'import',
        file: filePath,
        line: imp.line,
        bindings: Object.keys(imp.bindings ?? {}),
      }));
    }
  }

  static #projectContain({ session, resolved, depth }) {
    const messages = [GraphViews.#selfMessage(resolved)];
    if (resolved.kind === 'file') {
      const s = resolved.structure ?? {};
      const b = resolved.behavior ?? {};
      GraphViews.#appendImports(messages, s.imports, resolved.file, 'import');
      for (const [, exp] of Object.entries(s.exports ?? {})) {
        messages.push(GraphResolver.createMessage({
          depth: 1, direction: 'export', symbol: exp.displayName, kind: 'export', file: resolved.file, line: exp.line,
        }));
      }
      for (const [, cls] of Object.entries(s.classes ?? {})) {
        const classNode = GraphResolver.resolveNodeByName({ session, name: cls.node });
        if (!classNode) continue;
        messages.push(GraphResolver.createMessage({
          depth: 1, direction: 'child', symbol: classNode.displayName, kind: 'class', file: resolved.file, line: cls.line,
        }));
        if (depth >= 2) GraphViews.#appendClassMembers(messages, classNode, 2, depth);
      }
      for (const [, fn] of Object.entries(b.functions ?? {})) {
        messages.push(GraphResolver.createMessage({
          depth: 1, direction: 'child', symbol: fn.displayName, kind: 'function', file: resolved.file, line: fn.line,
        }));
      }
    } else if (resolved.kind === 'class') {
      GraphViews.#appendClassMembers(messages, resolved, 1, depth);
    } else if (resolved.kind === 'method' || resolved.kind === 'function') {
      const m = resolved.method ?? {};
      for (const [, param] of Object.entries(m.input ?? {})) {
        messages.push(GraphResolver.createMessage({
          depth: 1, direction: 'input', symbol: param.displayName, kind: 'param', file: resolved.file, line: m.line,
        }));
      }
      for (const [, call] of Object.entries(m.calls ?? {})) {
        messages.push(GraphResolver.createMessage({
          depth: 1, direction: 'calls', symbol: call.callee, kind: 'call', file: resolved.file, line: call.line,
        }));
      }
    }
    return GraphResolver.createResult({ flow: 'contain', focus: resolved.displayName, messages });
  }

  static #appendClassMembers(messages, node, baseDepth, maxDepth) {
    for (const [, method] of Object.entries(node.behavior?.methods ?? {})) {
      messages.push(GraphResolver.createMessage({
        depth: baseDepth, direction: 'child', symbol: method.displayName, kind: 'method', file: node.file, line: method.line,
      }));
      if (maxDepth > baseDepth) {
        for (const [, call] of Object.entries(method.calls ?? {})) {
          messages.push(GraphResolver.createMessage({
            depth: baseDepth + 1, direction: 'calls', symbol: call.callee, kind: 'call', file: node.file, line: call.line,
          }));
        }
      }
    }
  }

  static #projectCalls({ session, resolved, direction }) {
    const inbound = direction === 'in';
    const endpoint = inbound ? 'target' : 'source';
    const rows = session.query({
      sql: `WITH ${CALL_EDGE_CTES} SELECT * FROM call_edges
            WHERE ${endpoint}_${resolved.address ? 'address' : 'node'} = ?
            ORDER BY source_address, line, target_address LIMIT 501`,
      params: [resolved.address ?? resolved.nodeKey],
    });
    const messages = [
      GraphViews.#selfMessage(resolved, { address: resolved.name }),
      ...rows.slice(0, 500).map((row) => GraphResolver.createMessage({
        depth: 1,
        direction: inbound ? 'caller' : 'callee',
        symbol: inbound ? `${row.source_owner}.${row.source_display}` : row.callee,
        kind: inbound ? row.source_kind : row.target_kind ?? 'call',
        file: row.source_file,
        line: row.line,
        address: inbound ? row.source_address : row.target_address,
        via: row.callee,
        resolution: row.resolution,
      })),
    ];
    return GraphResolver.createResult({
      flow: 'call',
      focus: resolved.displayName,
      messages,
      proof: 'canonical-call-edges',
      completeness: 'partial',
      truncated: rows.length > 500,
      limitation: 'Only published canonical call edges are known; dynamic and unresolved calls may be missing.',
    });
  }

  static #projectDeps({ session, resolved, direction }) {
    const fileNode = resolved.kind === 'file'
      ? resolved
      : GraphResolver.resolveFileNode({ session, filePath: resolved.file });
    const filePath = fileNode?.file ?? resolved.file ?? resolved.displayName;
    const messages = [GraphResolver.createMessage({
      depth: 0, direction: 'self', symbol: filePath, kind: 'file', file: filePath,
    })];
    if (direction === 'out' || direction === 'both') {
      GraphViews.#appendImports(messages, fileNode?.structure?.imports, filePath, 'depends_on');
    }
    if (direction === 'in' || direction === 'both') {
      const name = fileNode?.name ?? resolved.name;
      const rows = session.query({
        sql: `SELECT json_extract(s.structure, '$.path') AS src_file
              FROM edge_rows e
              JOIN node_rows s ON e.source_node_key = s.node_key
              JOIN node_rows t ON e.target_node_key = t.node_key
              WHERE e.edge_kind = 'imports'
                AND (t.name = ? OR json_extract(t.structure, '$.path') = ?)
              GROUP BY src_file`,
        params: [name, filePath],
      });
      for (const dep of rows) {
        messages.push(GraphResolver.createMessage({
          depth: 1, direction: 'depended_by', symbol: dep.src_file, kind: 'file', file: dep.src_file,
        }));
      }
    }
    return GraphResolver.createResult({ flow: 'dep', focus: filePath, messages });
  }

  static #projectData({ resolved }) {
    const messages = [GraphViews.#selfMessage(resolved)];
    const m = resolved.method ?? {};
    for (const [, param] of Object.entries(m.input ?? {})) {
      messages.push(GraphResolver.createMessage({
        depth: 1, direction: 'source', symbol: param.displayName, kind: 'param', file: resolved.file, line: m.line,
      }));
    }
    for (const [, call] of Object.entries(m.calls ?? {})) {
      const args = (call.args ?? []).map((a) => a.expression).filter(Boolean);
      if (args.length > 0) {
        messages.push(GraphResolver.createMessage({
          depth: 1, direction: 'transform', symbol: call.callee, kind: 'call', file: resolved.file, line: call.line, args,
        }));
      }
    }
    const ret = m.output?.return;
    if (ret) {
      messages.push(GraphResolver.createMessage({
        depth: 1, direction: 'sink', symbol: ret.expression ?? 'return', kind: 'return', file: resolved.file, line: ret.line,
      }));
    }
    return GraphResolver.createResult({
      flow: 'data',
      focus: resolved.displayName,
      messages,
      completeness: 'partial',
      limitation: 'Method-local input/calls/return evidence only; destructured inputs and interprocedural flow may be absent.',
    });
  }

  static #projectCallPath({ session, src, tgt }) {
    if (!src.address || !tgt.address) {
      throw Object.assign(new Error('findCallPath requires two callable symbols.'), { code: 'SYMBOL_NOT_CALLABLE' });
    }
    const [row] = session.query({
      sql: `WITH RECURSIVE ${CALL_EDGE_CTES},
            walk(address, depth, visited, path) AS (
              SELECT ?, 0, '|' || hex(?) || '|', json('[]')
              UNION ALL
              SELECT e.target_address, w.depth + 1,
                     w.visited || hex(e.target_address) || '|',
                     json_insert(w.path, '$[#]', json_object(
                       'from', e.source_address, 'to', e.target_address,
                       'symbol', e.target_owner || '.' || e.target_display,
                       'file', e.source_file, 'line', e.line, 'via', e.callee))
              FROM walk w JOIN call_edges e ON e.source_address = w.address
              WHERE e.target_address IS NOT NULL AND w.depth < ?
                AND instr(w.visited, '|' || hex(e.target_address) || '|') = 0
              ORDER BY 2 LIMIT ?
            )
            SELECT (SELECT path FROM walk WHERE address = ? ORDER BY depth LIMIT 1) AS path,
                   count(*) AS expanded, max(depth) AS deepest FROM walk`,
      params: [src.address, src.address, SEQ_MAX_DEPTH, SEQ_MAX_STATES, tgt.address],
    });
    const found = row.path !== null;
    const steps = found ? GraphResolver.parseJson(row.path) : [];
    const messages = [
      GraphResolver.createMessage({
        depth: 0, direction: 'start', symbol: src.displayName, kind: src.kind, file: src.file, line: src.line, address: src.address,
      }),
      ...steps.map((step, index) => GraphResolver.createMessage({
        depth: index + 1, direction: 'step', kind: 'call', ...step, address: step.to,
      })),
      GraphResolver.createMessage({
        depth: steps.length + 1, direction: found ? 'end' : 'unresolved', symbol: tgt.displayName, kind: tgt.kind, file: tgt.file, line: tgt.line, address: tgt.address,
      }),
    ];
    return GraphResolver.createResult({
      flow: 'seq',
      focus: `${src.displayName} → ${tgt.displayName}`,
      messages,
      found,
      proof: 'canonical-call-edges',
      completeness: 'partial',
      limits: { maxDepth: SEQ_MAX_DEPTH, maxStates: SEQ_MAX_STATES, expanded: row.expanded },
      truncated: row.expanded >= SEQ_MAX_STATES || row.deepest >= SEQ_MAX_DEPTH,
      limitation: 'No path means none found in published resolved edges within these bounds.',
    });
  }

  static #resolve(session, symbol) {
    const resolved = GraphResolver.resolveSymbol({ session, symbol });
    if (!resolved) throw Object.assign(new Error(`Symbol not found: ${symbol}`), { code: 'SYMBOL_NOT_FOUND' });
    return resolved;
  }

  static #withLocalScope(session, result) {
    const local = session.localScope?.();
    return local ? { ...result, local } : result;
  }

  #dispatch(root, symbol, localOpts, callback) {
    const inferredSeed = !localOpts?.seed && (symbol.includes('/') || symbol.includes('::'))
      ? symbol
      : localOpts?.seed ?? null;
    return this.#withSession(root, { ...localOpts, seed: inferredSeed }, (session) => GraphViews.#withLocalScope(session, callback(session, GraphViews.#resolve(session, symbol))));
  }

  #withSession(root, localOpts, callback) {
    const {
      seed = null, upLevels = null, expandDepth = null, maxFiles = null, noCache = null,
    } = localOpts ?? {};
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root, module: 'codebase' });
    return this.dataService.withProjectionSession({
      root,
      owners: ['codebase'],
      seed,
      upLevels,
      expandDepth,
      maxFiles,
      noCache,
      callback: (session) => {
        session.assertOwnersLoaded({ requiredOwners: ['codebase'] });
        return callback(session);
      },
    });
  }
}
