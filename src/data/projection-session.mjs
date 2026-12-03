import path from 'node:path';

import { cacheKeyFor } from './cache/cache-key.mjs';
import { resolveDbPath } from './store/root-store.mjs';
import { FileOwner } from './file/files-owner.mjs';
import { admitOwners } from './owner-admission.mjs';
import { markIncompatibleOwner } from './owner-diagnostics.mjs';
import { ErrorObject } from '../errors/error-object.mjs';

// One request-scoped projection: admission, cache read-through, and a single
// read snapshot over one in-memory SQLite projection.
export class ProjectionSession {
  static async open(options) {
    const session = new ProjectionSession(options);
    try {
      await session.open();
      return session;
    } catch (error) {
      session.close();
      throw error;
    }
  }

  constructor({
    toolsApi, root, owners, config, auditLogger = null, progress = null, filePathsQuery = null,
    noCache = null, seed = null, upLevels = null, expandDepth = null, maxFiles = null,
  } = {}) {
    this.toolsApi = toolsApi;
    this.root = root;
    this.owners = owners;
    this.config = config;
    this.auditLogger = auditLogger;
    this.progress = progress;
    this.filePathsQuery = filePathsQuery;
    const localDefaults = config?.values?.local ?? {};
    this.noCache = noCache ?? !(config?.values?.cache?.enabled ?? true);
    this.localOptions = seed ? {
      seed,
      upLevels: upLevels ?? localDefaults.upLevels ?? 0,
      expandDepth: expandDepth ?? localDefaults.expandDepth ?? 1,
      maxFiles: maxFiles ?? localDefaults.maxFiles ?? 200,
    } : null;
    this.admissionErrors = new Map();
    this.loadErrors = new Map();
    this.requestedOwners = [...owners];
    this.db = null;
    this.store = null;
    this.cacheSession = null;
    this.closed = false;
  }

  async open() {
    // Dynamic imports avoid a ContextDb -> ToolsApi module cycle.  ToolsApi is
    // still the owner of the composed runtime object and its lifetime.
    const [{ ContextDb }, { FileBlockStore }, { CacheFoundationSession }] = await Promise.all([
      import('./sql/context-db.mjs'),
      import('./store/file-block-store.mjs'),
      import('./cache/cache-foundation.mjs'),
    ]);
    this.progress?.('session.open', { owners: this.owners.join(',') });
    this.progress?.('admission.start', { owners: this.owners.join(','), root: this.root });
    if (!this.localOptions) {
      await FileOwner.forRoot(this.root);
    }
    const admission = await admitOwners({
      root: this.root,
      owners: this.owners,
      config: this.config,
      progress: this.progress,
      localOptions: this.localOptions,
    });
    this.admissionErrors = admission.errors;
    this.owners = this.owners.filter((owner) => !this.admissionErrors.has(owner));
    this.progress?.('admission.end', {
      owners: this.requestedOwners.join(','),
      active_owners: this.owners.join(','),
      root: this.root,
      error_count: this.admissionErrors.size,
    });
    const dbPath = this.noCache ? ':memory:' : resolveDbPath({ config: this.config, root: this.root });
    this.store = new FileBlockStore().open({ dbPath });
    for (const [owner, error] of this.admissionErrors) {
      markIncompatibleOwner({
        fileBlockStore: this.store,
        owner,
        root: this.root,
        error,
      });
    }
    this.cacheSession = new CacheFoundationSession({ root: this.root });
    this.progress?.('cache.read', { owners: this.owners.join(','), source: 'after-admission' });
    this.progress?.('projection.build.start', { owners: this.owners.join(',') });
    const buildStarted = performance.now();
    this.auditLogger?.event('ctx.build.start', {
      root: this.root,
      owners: this.owners,
      file_block_cache_enabled: true,
    });
    let result;
    try {
      result = await this.toolsApi.loadFileBlocks({
        root: this.root,
        owners: this.owners,
        fileBlockStore: this.store,
        filePaths: null,
        admittedInputs: admission.inputs,
        admissionErrors: this.admissionErrors,
        auditLogger: this.auditLogger,
        progress: this.progress,
      });
      const fileBlockCount = result.receipts.reduce(
        (count, receipt) => count + (receipt.file_count ?? receipt.file_block_count ?? 0),
        0,
      );
      this.auditLogger?.event('ctx.build.end', {
        root: this.root,
        owners: this.owners,
        file_block_count: fileBlockCount,
        duration_ms: Math.round(performance.now() - buildStarted),
      });
    } catch (error) {
      this.auditLogger?.event('ctx.build.error', {
        level: 'error',
        root: this.root,
        owners: this.owners,
        duration_ms: Math.round(performance.now() - buildStarted),
        error,
      });
      throw error;
    }
    this.loadErrors = new Map((result.loadErrors ?? []).map(({ owner, error }) => [owner, error]));
    for (const [owner, error] of this.loadErrors) {
      markIncompatibleOwner({
        fileBlockStore: this.store,
        owner,
        root: this.root,
        error,
      });
    }
    this.owners = this.owners.filter((owner) => !this.loadErrors.has(owner));
    // The projection is a SQL pre-join over the cache FileBlock base: bind it
    // only after admission and load isolation have selected active owners.
    this.db = new ContextDb({ fileBlockStore: this.store });
    this.db.attachProjection({
      owners: this.owners,
      cacheKeys: this.owners.map((owner) => cacheKeyFor(owner, this.root)),
      result,
    });
    this.cacheSession.addReceiptFromBuild(this.db.lastBuildReceipts);
    // Bind one SQLite read snapshot after owner publication and before the
    // session becomes queryable. Later cache publication cannot mix generations
    // into this projection session.
    this.store.beginReadSnapshot();
    this.progress?.('projection.build', { file_block_count: this.db.lastBuildReceipts.reduce((count, receipt) => count + (receipt.file_count ?? receipt.file_block_count ?? 0), 0) });
  }

  query({ sql, params = [] } = {}) {
    this.assertOpen();
    this.progress?.('query', { operation: 'sql' });
    return this.db.query({ sql, params });
  }

  sql({ sql, params = [] } = {}) {
    this.assertOpen();
    this.progress?.('query', { operation: 'sql' });
    return this.db.runUserSql({ sql, params });
  }

  result({ rows, withCacheReceipt = false } = {}) {
    this.assertOpen();
    this.progress?.('project', { row_count: rows.length });
    return withCacheReceipt ? { rows, cache: this.cacheSession.summary() } : rows;
  }

  cacheReceipt() {
    this.assertOpen();
    return this.cacheSession.summary();
  }

  buildReceipts() {
    this.assertOpen();
    return [...this.db.lastBuildReceipts];
  }

  localScope() {
    this.assertOpen();
    if (!this.localOptions) return null;
    const receipt = this.db.lastBuildReceipts.find((item) => item.scope === 'local');
    return {
      scope: 'local',
      coverage: receipt?.coverage ?? 'partial',
      noCache: this.noCache,
      ...(receipt?.local_meta ?? this.localOptions),
    };
  }

  async sourceOwnerFor(root = this.root) {
    this.assertOpen();
    const candidate = path.resolve(root);
    const declaredRoots = [
      this.root,
      ...(this.config?.values?.globalSkillRoots ?? [])
        .map((source) => source?.absolutePath)
        .filter(Boolean),
    ].map((source) => path.resolve(source));
    if (!declaredRoots.some((declaredRoot) => isWithinRoot(candidate, declaredRoot))) {
      const error = new Error(`Source root is not admitted by the Unified Data Service session: ${root}`);
      error.code = 'SOURCE_ROOT_NOT_ADMITTED';
      throw error;
    }
    return FileOwner.forRoot(candidate);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db?.close();
    } finally {
      this.cacheSession?.close();
      this.store?.close();
      this.progress?.('session.close', { owners: this.owners.join(',') });
    }
  }

  assertOpen() {
    if (this.closed || !this.db) throw new Error('ToolsApi projection session is closed.');
  }

  assertOwnersLoaded({ requiredOwners = [] } = {}) {
    this.assertOpen();
    for (const owner of requiredOwners) {
      if (!this.loadErrors.has(owner)) continue;
      const loadError = this.loadErrors.get(owner);
      throw new ErrorObject({
        code: 'OWNER_LOAD_FAILED',
        message: loadError.message,
        cause: loadError,
        context: { owner, reason: loadError.message },
      });
    }
    if (requiredOwners.length === 0 && this.owners.length === 0 && this.loadErrors.size > 0) {
      const [owner, loadError] = this.loadErrors.entries().next().value;
      throw new ErrorObject({
        code: 'OWNER_LOAD_FAILED',
        message: loadError.message,
        cause: loadError,
        context: { owner, reason: loadError.message },
      });
    }
  }
}

function isWithinRoot(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
