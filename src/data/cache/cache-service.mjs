import { DEFAULT_CACHE_OWNERS } from '../../api/tools.schema.mjs';

export class CacheService {
  constructor({ runtime }) {
    this.runtime = runtime;
  }

  async getStatus({ root, owners }) {
    const resolved = owners ?? [...DEFAULT_CACHE_OWNERS];
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root, owners: resolved });
    const rows = await this.runtime.toolsApi.cacheStatus({
      root,
      owners: resolved,
      config: this.runtime.getConfig(root),
    });
    return { object: 'CacheStatus', summary: { owners: rows.length }, owners: rows };
  }

  async refresh({ root, owners }) {
    const resolved = owners ?? [...DEFAULT_CACHE_OWNERS];
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root, owners: resolved });
    const result = await this.runtime.toolsApi.cacheBuild({
      root,
      owners: resolved,
      config: this.runtime.getConfig(root),
    });
    return { object: 'CacheBuild', owners: resolved, ...result };
  }

  async clear({ root, owners }) {
    const resolved = owners ?? [...DEFAULT_CACHE_OWNERS];
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root, owners: resolved });
    const cleared = await this.runtime.toolsApi.cacheClear({
      root,
      owners: resolved,
      config: this.runtime.getConfig(root),
    });
    return { object: 'CacheClear', ...cleared };
  }

  async gc({ root }) {
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root });
    const result = await this.runtime.dataService.cacheGc({
      root,
      config: this.runtime.getConfig(root),
    });
    return { object: 'CacheGc', ...result };
  }
}
