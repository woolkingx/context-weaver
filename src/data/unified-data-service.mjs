import path from 'node:path';

import { CacheAdmin } from './cache/cache-admin.mjs';
import { FileOwner } from './file/files-owner.mjs';
import { ToolsApi } from './tools-api.mjs';

export class UnifiedDataService {
  constructor({ runtime, ...options } = {}) {
    if (!runtime) throw new TypeError('UnifiedDataService requires runtime.');
    this.runtime = runtime;
    this.toolsApi = new ToolsApi(options);
    this.cacheAdmin = new CacheAdmin({ toolsApi: this.toolsApi, fileBlockRouter: this.toolsApi.fileBlockRouter });
  }

  openProjectionSession(options) {
    return this.toolsApi.openProjectionSession(options);
  }

  cacheStatus(options) {
    return this.cacheAdmin.status(options);
  }

  cacheBuild(options) {
    return this.cacheAdmin.build({
      ...options,
      deferTask: (task) => this.runtime.deferTask?.(task),
    });
  }

  // Reached as runtime.toolsApi.cacheClear(payload); clearing needs no instance state.
  // eslint-disable-next-line class-methods-use-this
  cacheClear(options) {
    return CacheAdmin.clear(options);
  }

  // eslint-disable-next-line class-methods-use-this
  cacheGc(options) {
    return CacheAdmin.gc(options);
  }

  async withFileOwner({ root, scopePaths = null, callback } = {}) {
    const config = this.runtime.getConfig(root);
    const resolvedRoot = path.resolve(root);
    const declaredRoots = [
      resolvedRoot,
      ...(config?.values?.globalSkillRoots ?? []).map((source) => source?.absolutePath).filter(Boolean),
    ].map((source) => path.resolve(source));
    return FileOwner.withSession(async () => {
      const fileOwner = await FileOwner.forRoot(root, scopePaths ? { scopePaths } : {});
      return callback({
        config,
        sourceOwnerFor: async (sourceRoot = root) => {
          const candidate = path.resolve(sourceRoot);
          const allowed = declaredRoots.some(
            (declared) => candidate === declared || candidate.startsWith(`${declared}${path.sep}`),
          );
          if (!allowed) {
            const error = new Error(`Source root is not admitted by the Unified Data Service session: ${sourceRoot}`);
            error.code = 'SOURCE_ROOT_NOT_ADMITTED';
            throw error;
          }
          return candidate === resolvedRoot ? fileOwner : FileOwner.forRoot(sourceRoot);
        },
      });
    });
  }

  async withProjectionSession({
    root, owners, callback, noCache = null, seed = null, upLevels = null, expandDepth = null, maxFiles = null,
  } = {}) {
    const config = this.runtime.getConfig(root);
    const localDefaults = config?.values?.local ?? {};
    const resolvedNoCache = noCache ?? !(config?.values?.cache?.enabled ?? true);
    const resolvedUpLevels = upLevels ?? localDefaults.upLevels ?? 0;
    const resolvedExpandDepth = expandDepth ?? localDefaults.expandDepth ?? 1;
    const resolvedMaxFiles = maxFiles ?? localDefaults.maxFiles ?? 200;
    const activeSession = this.runtime.projectionSession;
    if (activeSession) {
      if (activeSession.root !== root || owners.some((owner) => !activeSession.owners.includes(owner))) {
        throw new Error('The active Unified Data Service session does not admit this root or owner set.');
      }
      return callback(activeSession);
    }

    const session = await this.toolsApi.openProjectionSession({
      root,
      owners,
      config,
      noCache: resolvedNoCache,
      seed,
      upLevels: resolvedUpLevels,
      expandDepth: resolvedExpandDepth,
      maxFiles: resolvedMaxFiles,
      auditLogger: this.runtime.auditLogger,
      progress: (step, fields) => this.runtime.progress(step, fields),
    });
    try {
      return await callback(session);
    } finally {
      session.close();
    }
  }
}
