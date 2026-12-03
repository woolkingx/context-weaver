import path from 'node:path';

const LOCAL_MODULE_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'];

// Cross-File Reference Projector Domain Class
export class CodebaseReferenceProjector {
  static projectLocalReferences(blocks, admittedPaths) {
    const projectedBlocks = blocks.map((block) => ({
      ...block,
      nodes: [...block.nodes],
      edges: [...block.edges],
    }));
    const normalizedPaths = new Set(admittedPaths.map(this.#normalizeRelativePath));
    const nodes = projectedBlocks.flatMap((block) => block.nodes);
    const nodeByName = new Map(nodes.map((node) => [node.name, node]));
    const fileByPath = new Map(
      nodes
        .filter((node) => node.structure?.kind === 'file' && node.structure.path)
        .map((node) => [this.#normalizeRelativePath(node.structure.path), node]),
    );
    for (const block of projectedBlocks) {
      block.edges = block.edges.map((edge) => {
        const match = /^(.*)#structure\.imports\.([^.]+)$/.exec(edge.frompath);
        if (!match) return edge;
        const source = nodeByName.get(match[1]);
        const imported = source?.structure?.imports?.[match[2]]?.module;
        const targetPath = this.#resolveLocalModule(source?.structure?.path, imported, normalizedPaths);
        const targetName = targetPath ? `codebase:${targetPath}` : null;
        if (!targetName || !nodeByName.has(targetName) || edge.topath === `${targetName}#structure`) return edge;
        return { ...edge, topath: `${targetName}#structure` };
      });
    }

    // Parsers resolve calls within one file. This second projection resolves
    // the remaining imported bindings after all FileBlocks are available, so
    // it can remain a pure graph projection rather than leaking repository
    // knowledge into each language parser.
    for (const block of projectedBlocks) {
      block.edges = block.edges.map((edge) => {
        if (edge.kind !== 'calls') return edge;
        const sourceName = this.#nodeName(edge.frompath);
        const caller = nodeByName.get(sourceName);
        const sourceFile = fileByPath.get(this.#normalizeRelativePath(caller?.structure?.path));
        const call = this.#readNodePath(caller, edge.frompath.slice(sourceName.length + 1));
        const existingTarget = nodeByName.get(this.#nodeName(edge.topath));
        if (existingTarget?.structure?.path && existingTarget.structure.path === sourceFile?.structure?.path) return edge;
        const target = this.#resolveImportedCall(call?.callee, sourceFile, fileByPath, normalizedPaths, nodeByName);
        if (target) {
          const topath = `${target.node}#${target.path}`;
          return edge.topath === topath ? edge : { ...edge, topath };
        }
        if (!this.#isImportedCall(call?.callee, sourceFile, normalizedPaths)) return edge;
        const external = this.#ensureExternalCall(block, call.callee, nodeByName);
        const topath = `${external.name}#behavior.invoke`;
        return edge.topath === topath ? edge : { ...edge, topath };
      });
    }

    for (const block of projectedBlocks) {
      if (!block.value?.ast) continue;
      block.value = {
        ...block.value,
        ast: {
          ...block.value.ast,
          nodes: block.nodes,
          edges: block.edges,
        },
      };
    }

    const referencedNames = new Set(projectedBlocks.flatMap((block) => block.edges.flatMap((edge) => [this.#nodeName(edge.frompath), this.#nodeName(edge.topath)])));
    const removableKinds = new Set(['external_module', 'external_symbol']);
    for (const block of projectedBlocks) {
      const retained = block.nodes.filter((node) => !removableKinds.has(node.structure?.kind) || referencedNames.has(node.name));
      if (retained.length !== block.nodes.length) {
        block.nodes = retained;
      }
    }

    return { blocks: projectedBlocks };
  }

  static #resolveImportedCall(callee, sourceFile, fileByPath, admittedPaths, nodeByName) {
    if (!sourceFile || typeof callee !== 'string') return null;
    const segments = callee.split('.');
    if (segments.length < 1 || segments.length > 2 || segments.some((segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment))) return null;
    if (segments[0] === 'this' || segments[0] === 'self') return null;

    for (const entry of Object.values(sourceFile.structure?.imports ?? {})) {
      const binding = entry.bindings?.[segments[0]];
      if (!binding) continue;
      const targetPath = this.#resolveLocalModule(sourceFile.structure.path, entry.module, admittedPaths);
      const targetFile = fileByPath.get(targetPath);
      if (!targetFile) continue;

      const exportName = segments.length === 1
        ? (binding === '*' ? null : binding)
        : (binding === '*' ? segments[1] : binding);
      if (!exportName) continue;
      const exported = this.#findExport(targetFile, exportName, fileByPath, admittedPaths);
      if (!exported) continue;
      if (segments.length === 1) return exported;
      const member = this.#findMember(nodeByName.get(exported.node), segments[1]);
      if (member) return { node: exported.node, path: member };
    }
    return null;
  }

  static #isImportedCall(callee, sourceFile, admittedPaths) {
    if (!sourceFile || typeof callee !== 'string') return false;
    const segments = callee.split('.');
    if (segments.length < 1 || segments.length > 2 || segments.some((segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment))) return false;
    if (segments[0] === 'this' || segments[0] === 'self') return false;
    return Object.values(sourceFile.structure?.imports ?? {}).some((entry) => {
      if (!entry.bindings?.[segments[0]]) return false;
      return !!this.#resolveLocalModule(sourceFile.structure.path, entry.module, admittedPaths);
    });
  }

  static #ensureExternalCall(block, callee, nodeByName) {
    const name = `external:external_symbol:${Buffer.from(`symbol:${callee}`, 'utf8').toString('base64url')}`;
    let node = nodeByName.get(name);
    if (!node) {
      node = { name, structure: { kind: 'external_symbol', displayName: `symbol:${callee}` }, behavior: { invoke: {} } };
      nodeByName.set(name, node);
      block.nodes.push(node);
    }
    return node;
  }

  static #findExport(fileNode, displayName, fileByPath = null, admittedPaths = null, seen = new Set()) {
    const direct = Object.values(fileNode?.structure?.exports ?? {}).find((entry) => entry.displayName === displayName);
    if (direct || !fileByPath || !admittedPaths) return direct ?? null;
    const filePath = this.#normalizeRelativePath(fileNode?.structure?.path);
    if (seen.has(filePath)) return null;
    seen.add(filePath);
    for (const entry of Object.values(fileNode?.structure?.reexports ?? {})) {
      if (entry.imported !== '*' && entry.displayName !== displayName) continue;
      const targetPath = this.#resolveLocalModule(filePath, entry.module, admittedPaths);
      const targetFile = fileByPath.get(targetPath);
      const resolved = this.#findExport(targetFile, entry.imported === '*' ? displayName : entry.imported, fileByPath, admittedPaths, seen);
      if (resolved) return resolved;
    }
    return null;
  }

  static #findMember(node, displayName) {
    for (const [collectionName, collection] of Object.entries({
      methods: node?.behavior?.methods,
      functions: node?.behavior?.functions,
    })) {
      const entry = Object.entries(collection ?? {}).find(([, contract]) => contract.displayName === displayName);
      if (entry) return `behavior.${collectionName}.${entry[0]}`;
    }
    return null;
  }

  static #readNodePath(node, surface) {
    let value = node;
    for (const segment of String(surface ?? '').split('.')) {
      value = value?.[segment];
      if (value == null) return null;
    }
    return value;
  }

  static #resolveLocalModule(sourcePath, moduleName, admittedPaths) {
    if (!sourcePath || typeof moduleName !== 'string' || !moduleName.startsWith('.')) return null;
    const base = this.#normalizeRelativePath(path.posix.join(path.posix.dirname(sourcePath), moduleName));
    const candidates = [base];
    if (!path.posix.extname(base)) {
      for (const extension of LOCAL_MODULE_EXTENSIONS) candidates.push(`${base}${extension}`);
      for (const extension of LOCAL_MODULE_EXTENSIONS) candidates.push(path.posix.join(base, `index${extension}`));
    }
    return candidates.find((candidate) => admittedPaths.has(candidate)) ?? null;
  }

  static #normalizeRelativePath(value) {
    return path.posix.normalize(String(value ?? '').replaceAll('\\', '/')).replace(/^\.\//, '');
  }

  static #nodeName(endpoint) {
    return String(endpoint).split('#', 1)[0];
  }
}
