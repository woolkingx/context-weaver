import {
  existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { ErrorObject } from '../../errors/error-object.mjs';
import { normalizeRoot } from '../../worktree/normalize-root.mjs';
import { sha256Text } from '../cache/source-fingerprint.mjs';

const HASH_PREFIX_LENGTH = 12;
const LAST_ACCESSED_THROTTLE_MS = 60 * 60 * 1000;

export class RootStore {
  #baseDir;

  constructor({ baseDir }) {
    this.#baseDir = baseDir;
  }

  // paths.cacheDir is the root of the per-root caches (ADR-007).
  static resolveDbPath({ config, root }) {
    if (!config?.paths?.cacheDir) {
      throw new ErrorObject({ code: 'CACHE_CONFIG_MISSING', message: 'Cache configuration is missing paths.cacheDir.' });
    }
    return new RootStore({ baseDir: config.paths.cacheDir }).open({ root }).dbPath;
  }

  static hasDb({ config, root }) {
    if (!config?.paths?.cacheDir) {
      throw new ErrorObject({ code: 'CACHE_CONFIG_MISSING', message: 'Cache configuration is missing paths.cacheDir.' });
    }
    const resolved = new RootStore({ baseDir: config.paths.cacheDir }).resolve({ root });
    return existsSync(resolved.dbPath) ? resolved.dbPath : null;
  }

  resolve({ root }) {
    const normalized = normalizeRoot(root);
    const hash = sha256Text(normalized).slice(0, HASH_PREFIX_LENGTH);
    const dir = path.join(this.#baseDir, hash);
    return {
      dir,
      dbPath: path.join(dir, 'cache.db'),
      metaPath: path.join(dir, 'meta.json'),
      root: normalized,
      hash,
    };
  }

  open({ root }) {
    const resolved = this.resolve({ root });
    mkdirSync(resolved.dir, { recursive: true });
    const now = new Date();
    if (!existsSync(resolved.metaPath)) {
      writeFileSync(resolved.metaPath, JSON.stringify({
        root: resolved.root,
        hash: resolved.hash,
        created: now.toISOString(),
        lastAccessed: now.toISOString(),
      }, null, 2));
    } else {
      try {
        const meta = JSON.parse(readFileSync(resolved.metaPath, 'utf8'));
        const lastMs = meta.lastAccessed ? Date.parse(meta.lastAccessed) : 0;
        if (!Number.isFinite(lastMs) || now.getTime() - lastMs >= LAST_ACCESSED_THROTTLE_MS) {
          writeFileSync(resolved.metaPath, JSON.stringify({
            ...meta,
            lastAccessed: now.toISOString(),
          }, null, 2));
        }
      } catch {
        // Ignore corrupt/transient meta.json reads when resolving dbPath.
      }
    }
    return resolved;
  }

  prune({ ttlDays = 30, retiredGraceHours = 24, maxTotalMb = 512 } = {}) {
    if (!existsSync(this.#baseDir)) return { removedDirs: 0, removedRetired: 0 };
    const now = Date.now();
    const retiredCutoff = now - retiredGraceHours * 60 * 60 * 1000;
    const ttlCutoff = now - ttlDays * 24 * 60 * 60 * 1000;
    const maxBytes = maxTotalMb * 1024 * 1024;
    let removedDirs = 0;
    let removedRetired = 0;
    const surviving = [];
    for (const entry of readdirSync(this.#baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(this.#baseDir, entry.name);
      for (const file of readdirSync(dirPath)) {
        if (!file.includes('.retired-')) continue;
        const retiredPath = path.join(dirPath, file);
        try {
          if (statSync(retiredPath).mtimeMs < retiredCutoff) {
            unlinkSync(retiredPath);
            removedRetired += 1;
          }
        } catch {
          // Ignore concurrent cleanup.
        }
      }
      const metaPath = path.join(dirPath, 'meta.json');
      if (!existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
        const lastMs = Date.parse(meta.lastAccessed ?? meta.created ?? '');
        const missingRoot = typeof meta.root === 'string' && !existsSync(meta.root);
        const expired = Number.isFinite(lastMs) && lastMs < ttlCutoff;
        if (missingRoot || expired) {
          rmSync(dirPath, { recursive: true, force: true });
          removedDirs += 1;
        } else {
          surviving.push({ dirPath, lastMs: Number.isFinite(lastMs) ? lastMs : 0, bytes: directoryBytes(dirPath) });
        }
      } catch {
        // Leave unreadable entries untouched.
      }
    }
    let totalBytes = surviving.reduce((sum, item) => sum + item.bytes, 0);
    if (totalBytes > maxBytes) {
      surviving.sort((a, b) => a.lastMs - b.lastMs);
      for (const item of surviving) {
        if (totalBytes <= maxBytes) break;
        try {
          rmSync(item.dirPath, { recursive: true, force: true });
          totalBytes -= item.bytes;
          removedDirs += 1;
        } catch {
          // Ignore concurrent cleanup.
        }
      }
    }
    return { removedDirs, removedRetired };
  }
}

function directoryBytes(dirPath) {
  let total = 0;
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    try {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isFile()) total += statSync(fullPath).size;
    } catch {
      // Ignore transient files.
    }
  }
  return total;
}

// paths.cacheDir is the root of the per-root caches (ADR-007).
export function resolveDbPath(payload) {
  return RootStore.resolveDbPath(payload);
}
