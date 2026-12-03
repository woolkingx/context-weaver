import path from 'node:path';

import { CodebaseFileBlockCacheGenerator } from './codebase-file-block-cache-generator.mjs';
import { CodebaseReferenceProjector } from './codebase-reference-projector.mjs';

const CODEBASE_BUILD_CONCURRENCY = 8;

// FileBlock Builder Domain Class
export class CodebaseFileBlockBuilder {
  static async build({
    input, readFileBlock, readFileBlockMetadata = null, auditLogger = null,
  }) {
    const { files } = input.fileSet;
    const generator = input.generator ?? new CodebaseFileBlockCacheGenerator({ root: input.root, fileOwner: input.fileOwner });
    const results = await this.#mapConcurrent(files, async (file) => {
      const { content, contentHash, metadataHit } = input.contentByPath.get(file.path);
      const fingerprint = CodebaseFileBlockCacheGenerator.fileFingerprint({
        filePath: file.path,
        contentHash,
      });
      const cachedMetadata = readFileBlockMetadata
        ? readFileBlockMetadata(input.root, file.path, fingerprint)
        : null;
      if (cachedMetadata && cachedMetadata.fingerprint === fingerprint) {
        return { block: null, reused: true, metadataHit };
      }
      const cached = readFileBlock
        ? readFileBlock(input.root, file.path, fingerprint)
        : null;
      if (cached) {
        const projection = cached.value?.projection ?? cached.value?.ast ?? cached;
        return {
          block: {
            root_id: input.root,
            filePath: file.path,
            fingerprint,
            mtimeMs: file.mtimeMs,
            size: file.size,
            contentHash,
            nodes: projection.nodes ?? [],
            edges: projection.edges ?? [],
            ...(cached.value?.ast ? { ast: cached.value.ast } : cached.ast ? { ast: cached.ast } : {}),
            value: cached.value,
          },
          reused: true,
          metadataHit,
        };
      }
      const generated = await generator.generate({
        filePath: file.path,
        mtimeMs: file.mtimeMs,
        content,
        contentHash,
      });
      for (const diagnostic of generated.diagnostics ?? []) {
        auditLogger?.event('ctx.frontend.diagnostic', {
          level: 'warn',
          owner: 'codebase',
          file: file.path,
          code: diagnostic.code,
          message: diagnostic.message,
        });
      }
      const ast = generated.block.ast ?? {
        format: 'ctx.ast.v1',
        language: this.languageForPath(file.path),
        parser_version: 'unavailable',
        root: { kind: 'unavailable', path: file.path },
      };
      const {
        root: _debugAstRoot, raw: _debugRaw, raw_text: _debugRawText, ...astHeader
      } = ast;
      const valueAst = {
        ...astHeader,
        root: { kind: ast.root?.kind ?? 'SourceFile', path: file.path },
        nodes: generated.block.nodes,
        edges: generated.block.edges,
        source_text: content,
        capability: generated.diagnostics?.length || ast.parser_version === 'unavailable' || ast.parser_version?.startsWith('partial-')
          ? 'partial'
          : (ast.capability ?? 'guaranteed'),
        ...(generated.diagnostics?.length ? { diagnostics: generated.diagnostics } : {}),
      };
      return {
        block: {
          root_id: input.root, filePath: file.path, fingerprint, mtimeMs: file.mtimeMs, size: file.size, contentHash, nodes: generated.block.nodes, edges: generated.block.edges, ast: valueAst, value: { ast: valueAst },
        },
        reused: false,
        metadataHit: false,
      };
    }, CODEBASE_BUILD_CONCURRENCY);

    const blocks = results.map((result) => result.block).filter(Boolean);
    const rebuiltPaths = new Set(results.filter((result) => !result.reused).map((result) => result.block.filePath));
    const metadataPaths = new Set(results
      .filter((result) => result.block && result.reused && !result.metadataHit)
      .map((result) => result.block.filePath));
    const reusedBlocks = results.filter((result) => result.reused).length;

    let projectionBlocks = blocks;
    if (rebuiltPaths.size > 0 && blocks.length < files.length && readFileBlock) {
      const byPath = new Map(blocks.map((block) => [block.filePath, block]));
      projectionBlocks = files.map((file) => {
        if (byPath.has(file.path)) return byPath.get(file.path);
        const { contentHash } = input.contentByPath.get(file.path);
        const fingerprint = CodebaseFileBlockCacheGenerator.fileFingerprint({ filePath: file.path, contentHash });
        const cached = readFileBlock(input.root, file.path, fingerprint);
        if (!cached) return null;
        const proj = cached.value?.projection ?? cached.value?.ast ?? cached;
        return {
          root_id: input.root,
          filePath: file.path,
          fingerprint,
          mtimeMs: file.mtimeMs,
          size: file.size,
          contentHash,
          nodes: proj.nodes ?? [],
          edges: proj.edges ?? [],
          ...(cached.value?.ast ? { ast: cached.value.ast } : cached.ast ? { ast: cached.ast } : {}),
          value: cached.value,
        };
      }).filter(Boolean);
    }

    const projection = projectionBlocks.length === files.length
      ? CodebaseReferenceProjector.projectLocalReferences(projectionBlocks, files.map((file) => file.path))
      : { blocks };
    const publishedBlocks = blocks.filter((block) => rebuiltPaths.has(block.filePath) || metadataPaths.has(block.filePath));
    const snapshot = this.flattenBlocks(projection.blocks);
    auditLogger?.event('ctx.codebase.blocks', {
      owner: 'codebase',
      files_total: files.length,
      files_reused: reusedBlocks,
      files_parsed: rebuiltPaths.size,
      files_published: publishedBlocks.length,
    });
    return {
      ...snapshot,
      // The in-memory projection must see the complete current generation.
      // Only changed blocks are written by the coordinator; returning just
      // those here would make a fresh ContextDb omit unchanged files.
      blocks,
      publishBlocks: publishedBlocks,
      blockPaths: files.map((file) => file.path),
      fileAsts: blocks.flatMap((block) => (block.ast ? [this.fileAstRecord(block)] : [])),
      cacheStats: {
        admitted: files.length,
        file_block_count: files.length,
        file_count: files.length,
        reused: reusedBlocks,
        rebuilt: rebuiltPaths.size,
        removed: 0,
      },
    };
  }

  static fileAstRecord(block) {
    return {
      file_path: block.filePath,
      format: block.ast.format ?? 'ctx.ast.v1',
      language: block.ast.language ?? this.languageForPath(block.filePath),
      parser_version: block.ast.parser_version ?? block.ast.version ?? 'unknown',
      ast: block.ast,
    };
  }

  static languageForPath(filePath) {
    const extension = path.extname(filePath).slice(1).toLowerCase();
    return ['js', 'mjs', 'cjs', 'jsx'].includes(extension)
      ? 'javascript'
      : ['ts', 'tsx'].includes(extension) ? 'typescript' : extension || 'unknown';
  }

  static flattenBlocks(blocks) {
    return {
      nodes: blocks.flatMap((block) => block.nodes),
      edges: blocks.flatMap((block) => block.edges),
    };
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
