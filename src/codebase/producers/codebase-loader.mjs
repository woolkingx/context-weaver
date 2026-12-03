import path from 'node:path';
import { createHash } from 'node:crypto';

import { LanguageParser } from '../parsers/language-parser.mjs';
import { CodebaseFileBlockBuilder } from './codebase-file-block-builder.mjs';
import { CodebaseFileBlockCacheGenerator } from './codebase-file-block-cache-generator.mjs';
import { FileOwner } from '../../data/file/files-owner.mjs';
import { ownerManifest } from '../../data/cache/source-fingerprint.mjs';
import { normalizeRoot } from '../../worktree/normalize-root.mjs';

const CODEBASE_ADMISSION_CONCURRENCY = 8;

export const CODEBASE_OWNER_DEFINITION = {
  name: 'codebase',
  // The separated-module topology changes owner identity and import closure;
  // bump the manifest generation so persistent blocks from the pre-refactor
  // src/ route cannot be replayed as current codebase truth.
  producerGeneration: 'codebase-v9-source-revision-capability',
  admit: (payload) => CodebaseAdmission.admit(payload),
  build: (payload) => CodebaseFileBlockBuilder.build(payload),
};

// 1. Codebase Admission Domain Class
export class CodebaseAdmission {
  // Codebase owns executable source and the repository-local support evidence
  // (schemas, plans, and configuration). Non-code text still receives a
  // complete, explicitly partial frontend value; it never becomes a support
  // owner FileBlock.
  static admitsFile(extension, relativePath) {
    if (LanguageParser.handlesExtension(extension) || extension === 'json') return true;
    // Plans are Codebase support evidence, but broad text admission would make
    // cache behavior depend on unrelated archives and research material.
    return extension === 'md' && String(relativePath).startsWith('docs/plan/');
  }

  static async admit({
    root,
    seed = null,
    upLevels = 0,
    expandDepth = 1,
    maxFiles = 200,
  } = {}) {
    if (typeof seed === 'string' && seed.trim().length > 0) {
      return new CodebaseLocalLoader({
        root,
        seed,
        upLevels,
        expandDepth,
        maxFiles,
      }).admit();
    }
    const rootPath = normalizeRoot(root);
    const fileOwner = await FileOwner.forRoot(rootPath);
    const fileSet = await fileOwner.listAdmittedFiles({
      maxFiles: Infinity,
      acceptExtension: (ext, rel) => this.admitsFile(ext, rel),
      withMtime: true,
      withSize: true,
    });
    const contentFingerprints = [];
    const contentByPath = new Map();
    const admittedContent = await this.#mapConcurrent(fileSet.files, async (file) => {
      const content = await fileOwner.readText(file.path);
      const contentHash = createHash('sha256').update(content).digest('hex');
      return { file, content, contentHash };
    }, CODEBASE_ADMISSION_CONCURRENCY);
    for (const { file, content, contentHash } of admittedContent) {
      contentByPath.set(file.path, { content, contentHash, metadataHit: false });
      contentFingerprints.push({ path: file.path, sha256: contentHash });
    }
    return {
      root: rootPath,
      fileOwner,
      fileSet,
      contentByPath,
      scope: 'full',
      coverage: 'full',
      manifest: await ownerManifest({
        fileSet: { ...fileSet, files: fileSet.files.map((file) => ({ ...file, root_id: rootPath, sha256: contentByPath.get(file.path).contentHash })) },
        policyInputs: await fileOwner.inputMetadataForFingerprint(),
        extraInputs: [{ contentFingerprints }],
        producerGeneration: CODEBASE_OWNER_DEFINITION.producerGeneration,
      }),
    };
  }

  static async mapConcurrent(items, mapper, concurrency) {
    return this.#mapConcurrent(items, mapper, concurrency);
  }

  static async #mapConcurrent(items, mapper, concurrency) {
    const results = new Array(items.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await mapper(items[index], index);
      }
    };
    const workerCount = Math.min(Math.max(1, concurrency), items.length);
    await Promise.all(Array.from({ length: workerCount }, worker));
    return results;
  }
}

// 1b. Hierarchical Local Codebase Loader Domain Class
// Loads a bounded local working set from a seed (file, symbol, or directory)
// by stepping upward directory levels and expanding forward AST references.
export class CodebaseLocalLoader {
  #root;

  #seed;

  #upLevels;

  #expandDepth;

  #maxFiles;

  #filesByPath = new Map();

  #contentByPath = new Map();

  #coveredDirs = [];

  #truncated = false;

  #rootOwner = null;

  constructor({
    root, seed, upLevels = 0, expandDepth = 1, maxFiles = 200,
  }) {
    this.#root = normalizeRoot(root);
    this.#seed = String(seed ?? '').trim();
    this.#upLevels = Math.max(0, Number.isFinite(Number(upLevels)) ? Math.floor(Number(upLevels)) : 0);
    this.#expandDepth = Math.max(0, Number.isFinite(Number(expandDepth)) ? Math.floor(Number(expandDepth)) : 1);
    this.#maxFiles = Math.max(1, Number.isFinite(Number(maxFiles)) ? Math.floor(Number(maxFiles)) : 200);
  }

  async admit() {
    const seedPath = CodebaseLocalLoader.#normalizeSeedPath(this.#seed);
    const seedDir = CodebaseLocalLoader.#resolveSeedDirectory(seedPath);
    const topDir = CodebaseLocalLoader.#topDirectoryForLevels(seedDir, this.#upLevels);
    const scopePaths = [...new Set([
      ...(topDir ? [topDir] : []),
      ...(seedPath && seedPath !== '.' && path.posix.extname(seedPath) ? [seedPath] : []),
    ])];
    const fileOwner = await FileOwner.forRoot(this.#root, { scopePaths });

    if (seedPath && seedPath !== '.' && path.posix.extname(seedPath)) {
      await this.#tryLoadFile(fileOwner, seedPath);
    }
    await this.#loadUpwardLevels(fileOwner, seedDir);
    let generator = null;
    if (this.#expandDepth > 0 && this.#filesByPath.size < this.#maxFiles) {
      generator = new CodebaseFileBlockCacheGenerator({ root: this.#root, fileOwner });
      await this.#expandAstReferences(fileOwner, generator);
    }

    const files = [...this.#filesByPath.values()].sort((a, b) => a.path.localeCompare(b.path));
    await this.#ensureContents(fileOwner, files);
    const expandedOutsideScope = files.some((file) => !scopePaths.some(
      (scope) => scope === '.' || file.path === scope || file.path.startsWith(`${scope}/`),
    ));
    const finalOwner = expandedOutsideScope
      ? await FileOwner.forRoot(this.#root, { scopePaths: files.map((file) => file.path) })
      : fileOwner;
    const finalGenerator = expandedOutsideScope && generator
      ? new CodebaseFileBlockCacheGenerator({ root: this.#root, fileOwner: finalOwner })
      : generator;
    const contentFingerprints = files.map((file) => ({
      path: file.path,
      sha256: this.#contentByPath.get(file.path).contentHash,
    }));
    const fileSet = {
      root: this.#root,
      files,
      totalFiles: files.length,
      truncated: this.#truncated,
    };
    return {
      root: this.#root,
      fileOwner: finalOwner,
      fileSet,
      contentByPath: this.#contentByPath,
      ...(finalGenerator ? { generator: finalGenerator } : {}),
      scope: 'local',
      coverage: 'partial',
      localMeta: {
        seed: this.#seed,
        upLevels: this.#upLevels,
        expandDepth: this.#expandDepth,
        maxFiles: this.#maxFiles,
        coveredDirs: [...this.#coveredDirs],
        truncated: this.#truncated,
      },
      manifest: await ownerManifest({
        fileSet: {
          ...fileSet,
          files: files.map((file) => ({
            ...file,
            root_id: this.#root,
            sha256: this.#contentByPath.get(file.path).contentHash,
          })),
        },
        policyInputs: await fileOwner.inputMetadataForFingerprint(),
        extraInputs: [{ contentFingerprints, scope: 'local', seed: this.#seed }],
        producerGeneration: CODEBASE_OWNER_DEFINITION.producerGeneration,
      }),
    };
  }

  static #normalizeSeedPath(rawSeed) {
    const withoutSymbol = rawSeed.split('::', 1)[0];
    const normalized = path.posix.normalize(withoutSymbol.replaceAll('\\', '/')).replace(/^\.\//, '');
    return normalized === '' ? '.' : normalized;
  }

  static #resolveSeedDirectory(seedPath) {
    if (seedPath === '.' || !path.posix.extname(seedPath)) return seedPath;
    const dir = path.posix.dirname(seedPath);
    return dir === '' ? '.' : dir;
  }

  static #topDirectoryForLevels(startDir, upLevels) {
    let dir = startDir;
    for (let level = 0; level < upLevels; level += 1) {
      if (dir === '.') break;
      dir = path.posix.dirname(dir);
    }
    return dir;
  }

  async #loadUpwardLevels(fileOwner, startDir) {
    let currentDir = startDir;
    for (let level = 0; level <= this.#upLevels; level += 1) {
      if (this.#filesByPath.size >= this.#maxFiles) {
        this.#truncated = true;
        break;
      }
      this.#coveredDirs.push(currentDir);
      const remaining = this.#maxFiles - this.#filesByPath.size;
      let listed;
      try {
        listed = await fileOwner.listAdmittedFiles({
          targetPath: currentDir,
          maxFiles: remaining + 1,
          acceptExtension: (ext, rel) => CodebaseAdmission.admitsFile(ext, rel),
          withMtime: true,
          withSize: true,
        });
      } catch {
        listed = { files: [] };
      }
      for (const file of listed.files) {
        if (this.#filesByPath.has(file.path)) continue;
        if (this.#filesByPath.size >= this.#maxFiles) {
          this.#truncated = true;
          break;
        }
        this.#filesByPath.set(file.path, file);
      }
      if (currentDir === '.' || this.#filesByPath.size >= this.#maxFiles) break;
      currentDir = path.posix.dirname(currentDir);
    }
  }

  async #expandAstReferences(fileOwner, generator) {
    let frontier = [...this.#filesByPath.keys()];
    const visited = new Set(frontier);
    for (let step = 0; step < this.#expandDepth && frontier.length > 0; step += 1) {
      if (this.#filesByPath.size >= this.#maxFiles) {
        this.#truncated = true;
        break;
      }
      const nextFrontier = [];
      await this.#ensureContents(fileOwner, frontier.map((filePath) => this.#filesByPath.get(filePath)));
      for (const filePath of frontier) {
        const entry = this.#contentByPath.get(filePath);
        if (!entry) continue;
        const targets = await CodebaseLocalLoader.#extractLocalTargets(filePath, entry, generator);
        for (const target of targets) {
          if (visited.has(target)) continue;
          visited.add(target);
          if (this.#filesByPath.size >= this.#maxFiles) {
            this.#truncated = true;
            break;
          }
          const loaded = await this.#tryLoadFile(fileOwner, target);
          if (loaded) nextFrontier.push(loaded.path);
        }
        if (this.#truncated) break;
      }
      frontier = nextFrontier;
    }
  }

  static async #extractLocalTargets(sourcePath, entry, generator) {
    const generated = await generator.generate({
      filePath: sourcePath,
      content: entry.content,
      contentHash: entry.contentHash,
    });
    const specifiers = new Set();
    for (const node of generated.block?.nodes ?? []) {
      for (const imp of Object.values(node.structure?.imports ?? {})) {
        if (typeof imp?.module === 'string') specifiers.add(imp.module);
      }
    }
    return LanguageParser.resolveImportTargets({ sourcePath, specifiers: [...specifiers] });
  }

  async #tryLoadFile(fileOwner, relativePath) {
    if (this.#filesByPath.has(relativePath)) return this.#filesByPath.get(relativePath);
    const ext = path.posix.extname(relativePath).slice(1).toLowerCase();
    if (!CodebaseAdmission.admitsFile(ext, relativePath)) return null;
    try {
      this.#rootOwner ??= await FileOwner.forRoot(this.#root).catch(() => fileOwner);
      const content = await this.#rootOwner.readText(relativePath);
      const contentHash = createHash('sha256').update(content).digest('hex');
      const file = {
        path: relativePath, extension: ext, mtimeMs: null, size: Buffer.byteLength(content, 'utf8'),
      };
      this.#filesByPath.set(relativePath, file);
      this.#contentByPath.set(relativePath, { content, contentHash, metadataHit: false });
      return file;
    } catch {
      return null;
    }
  }

  async #ensureContents(fileOwner, files) {
    const missing = files.filter((file) => file && !this.#contentByPath.has(file.path));
    if (missing.length === 0) return;
    const loaded = await CodebaseAdmission.mapConcurrent(missing, async (file) => {
      const content = await fileOwner.readText(file.path);
      const contentHash = createHash('sha256').update(content).digest('hex');
      return { file, content, contentHash };
    }, CODEBASE_ADMISSION_CONCURRENCY);
    for (const { file, content, contentHash } of loaded) {
      this.#contentByPath.set(file.path, { content, contentHash, metadataHit: false });
    }
  }
}
