import { cacheKeyFor } from './cache-key.mjs';
import { OwnerCacheCoordinator } from './persistent-owner-runner.mjs';
import { RootStore, resolveDbPath } from '../store/root-store.mjs';
import { FileOwner } from '../file/files-owner.mjs';
import { PERSISTENT_OWNER_DEFINITIONS } from '../persistent-owners.mjs';
import { admitOwners, assertRootAndOwners } from '../owner-admission.mjs';
import { incompatibleStatus, markIncompatibleOwner, ownerErrors } from '../owner-diagnostics.mjs';

// Cache lifecycle operations for one root: report freshness, build, and clear.
export class CacheAdmin {
  constructor({ toolsApi, fileBlockRouter }) {
    this.toolsApi = toolsApi;
    this.fileBlockRouter = fileBlockRouter;
  }

  async status({ config = null, fileBlockStore = null, ...options } = {}) {
    assertRootAndOwners({ root: options.root, owners: options.owners, scope: 'cache' });
    if (fileBlockStore) return this.#ownerStatus({ ...options, config }, fileBlockStore);
    const { FileBlockStore } = await import('../store/file-block-store.mjs');
    const store = new FileBlockStore().open({ dbPath: resolveDbPath({ config, root: options.root }) });
    try {
      return await this.#ownerStatus({ ...options, config }, store);
    } finally {
      store.close();
    }
  }

  async build({
    config, root, owners, auditLogger = null, progress = null, deferTask = null,
  } = {}) {
    assertRootAndOwners({ root, owners, scope: 'cache' });
    const { CacheSchema } = await import('../store/cache-schema.mjs');
    let session;
    try {
      session = await this.toolsApi.openProjectionSession({
        root, owners, config, noCache: false, auditLogger, progress,
      });
    } catch (error) {
      if (error?.code !== 'CACHE_SCHEMA_OLD') throw error;
      CacheSchema.quarantine({ dbPath: resolveDbPath({ config, root }) });
      session = await this.toolsApi.openProjectionSession({
        root, owners, config, noCache: false, auditLogger, progress,
      });
    }
    let result;
    try {
      result = {
        receipts: session.buildReceipts(),
        cache: session.cacheReceipt(),
        errors: ownerErrors({ admissionErrors: session.admissionErrors, loadErrors: session.loadErrors }),
      };
    } finally {
      session.close();
    }
    const dbPath = RootStore.hasDb({ config, root });
    const runMaintenance = async () => {
      if (dbPath) await CacheAdmin.#withStore({ dbPath, work: (store) => store.compact() });
      if (config?.paths?.cacheDir) new RootStore({ baseDir: config.paths.cacheDir }).prune();
    };
    if (typeof deferTask === 'function') deferTask(runMaintenance);
    else await runMaintenance();
    return result;
  }

  static async clear({ config, root, owners } = {}) {
    assertRootAndOwners({ root, owners, scope: 'cache' });
    const dbPath = RootStore.hasDb({ config, root });
    if (!dbPath) return { owners, root };
    return CacheAdmin.#withStore({
      dbPath,
      work: (store) => {
        for (const owner of owners) store.publication.drop({ owner, cacheKey: cacheKeyFor(owner, root) });
        store.compact({ force: true });
        return { owners, root };
      },
    });
  }

  static async gc({ config, root } = {}) {
    const dbPath = RootStore.hasDb({ config, root });
    const compacted = dbPath
      ? await CacheAdmin.#withStore({ dbPath, work: (store) => store.compact({ force: true }) })
      : { compacted: false };
    const pruned = config?.paths?.cacheDir
      ? new RootStore({ baseDir: config.paths.cacheDir }).prune()
      : { removedDirs: 0, removedRetired: 0 };
    return { root, compacted, pruned };
  }

  static async #withStore({ dbPath, work }) {
    const [{ FileBlockStore }, { CacheSchema }] = await Promise.all([
      import('../store/file-block-store.mjs'),
      import('../store/cache-schema.mjs'),
    ]);
    let store;
    try {
      store = new FileBlockStore().open({ dbPath });
    } catch (error) {
      if (error?.code !== 'CACHE_SCHEMA_OLD') throw error;
      CacheSchema.quarantine({ dbPath });
      store = new FileBlockStore().open({ dbPath });
    }
    try {
      return await work(store);
    } finally {
      store.close();
    }
  }

  async #ownerStatus(options, fileBlockStore) {
    const {
      root, owners, config = null, auditLogger = null, progress = null,
    } = options;
    const { inputs: admittedInputs, errors: admissionErrors } = await admitOwners({
      root, owners, config, progress,
    });
    for (const [owner, error] of admissionErrors) {
      markIncompatibleOwner({
        fileBlockStore, owner, root, error,
      });
    }
    const requests = owners.map((owner) => async () => {
      const admissionError = admissionErrors.get(owner);
      if (admissionError) {
        return incompatibleStatus({
          owner, root, fileBlockStore, error: admissionError,
        });
      }
      const definition = PERSISTENT_OWNER_DEFINITIONS.get(owner);
      if (!definition) throw new Error(`Unknown persistent owner: ${owner}`);
      auditLogger?.event('ctx.owner.status.start', { owner, root });
      progress?.('owner.status.start', { owner });
      const result = await new OwnerCacheCoordinator({
        name: definition.name,
        producerGeneration: definition.producerGeneration,
        produce: (payload) => definition.build(payload),
        fileBlockStore,
        auditLogger,
        progress,
      }).status({ root, input: admittedInputs.get(owner) });
      auditLogger?.event('ctx.owner.status.end', result);
      progress?.('owner.status.end', result);
      return result;
    });
    return FileOwner.withSession(() => this.fileBlockRouter.status({ ...options, requests }));
  }
}
