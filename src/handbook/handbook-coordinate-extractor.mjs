import crypto from 'node:crypto';

import { ownerManifest, sha256Text } from '../data/cache/source-fingerprint.mjs';
import {
  HANDBOOK_CHAPTERS_DIR,
  HANDBOOK_INDEX_PATH,
  HANDBOOK_SOURCE,
  HandbookStore,
  isHandbookSourceBoundaryError,
} from './unit-block-store.mjs';

const MAX_SUMMARY_CHARS = 720;

export async function handbookInputManifest(root, producerGeneration = 'handbook-unit-v1') {
  const store = await HandbookStore.open(root);
  try {
    const files = await Promise.all([
      { path: store.indexPath },
      ...store.blockFiles.map((file) => ({ path: file.path })),
    ].map(async ({ path }) => {
      const metadata = await store.fsx.stat(path);
      const content = await store.fsx.readText(path);
      return {
        path, mtimeMs: metadata.mtimeMs, size: metadata.size, sha256: sha256Text(content),
      };
    }));
    return ownerManifest({
      fileSet: { files },
      policyInputs: await store.fsx.inputMetadataForFingerprint(),
      extraInputs: [`handbook-source:${HANDBOOK_SOURCE}`],
      producerGeneration,
    });
  } finally {
    store.close();
  }
}

export class HandbookCoordinateExtractor {
  static async extract({ root, queryText = '' } = {}) {
    let store;
    try {
      store = await HandbookStore.open(root);
    } catch (error) {
      if (isHandbookSourceBoundaryError(error)) return unavailableResult(error.message, [error.code]);
      throw error;
    }

    try {
      const index = await store.readIndex();
      const blocks = store.blocks();
      const relations = store.relations();
      const chapters = buildChapters(index, blocks, relations, queryText);
      return {
        root: '.',
        source: HANDBOOK_SOURCE,
        formats: ['md', 'xml'],
        capability: 'guaranteed',
        freshness: 'fresh',
        count: chapters.length,
        chapters,
        blocks,
        relations,
        diagnostics: store.stats().unresolved.map((relation) => (
          `${relation.sourceId}: unresolved ${relation.type} target ${relation.targetId}`
        )),
      };
    } finally {
      store.close();
    }
  }
}

function buildChapters(index, blocks, relations, queryText) {
  const chapterIds = [...new Set(blocks.map((block) => block.chapter).filter(Boolean))];
  const order = readingOrder(index, chapterIds);
  const chapters = [{
    name: 'ctx.handbook.chapter.index',
    slug: 'index',
    path: HANDBOOK_INDEX_PATH,
    title: 'Context Weaver Handbook',
    semanticRole: 'navigation',
    summary: summarize(index),
    headings: extractHeadings(index),
    links: [],
    sourceFingerprint: fingerprint(index),
    order: 0,
    query: queryText,
    score: scoreChapter(queryText, HANDBOOK_INDEX_PATH, index, []),
    diagnostics: [],
  }];

  for (const [position, chapterId] of order.entries()) {
    const group = blocks.filter((block) => block.chapter === chapterId);
    const content = group.map((block) => block.content).filter(Boolean).join('\n\n');
    const chapterRelations = relations.filter((relation) => group.some((block) => block.id === relation.sourceId) && relation.type !== 'part_of');
    const slug = normalizeSlug(chapterId);
    chapters.push({
      name: `ctx.handbook.chapter.${slug}`,
      slug,
      path: group[0]?.sourcePath ?? `${HANDBOOK_CHAPTERS_DIR}/${slug}.xml`,
      title: titleForChapter(chapterId),
      semanticRole: chapterRole(slug),
      summary: summarize(content),
      headings: group.map((block) => block.id),
      links: chapterRelations.map((relation) => ({
        label: relation.type,
        target: relation.targetId,
        local: blocks.some((block) => block.id === relation.targetId),
      })),
      sourceFingerprint: fingerprint(group.map((block) => block.fingerprint).join('|')),
      order: position + 1,
      query: queryText,
      score: scoreChapter(queryText, `${chapterId} ${content}`, content, group.map((block) => block.id)),
      diagnostics: [],
    });
  }
  return chapters;
}

function readingOrder(index, chapterIds) {
  const code = String(index).match(/```text\s*([\s\S]*?)```/u)?.[1] ?? '';
  const ordered = [...code.matchAll(/[a-z][a-z-]+/gu)].map((match) => match[0]);
  return [...new Set([...ordered, ...chapterIds])].filter((chapter) => chapterIds.includes(chapter));
}

function titleForChapter(chapter) {
  return chapter.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join(' ');
}

function chapterRole(slug) {
  return slug === 'selection_policy' ? 'selection-policy' : slug;
}

function normalizeSlug(value) {
  return String(value ?? '').replace(/-/g, '_');
}

function extractHeadings(content) {
  return String(content).split(/\r?\n/u).filter((line) => /^#{1,4}\s+/u.test(line)).map((line) => line.replace(/^#{1,4}\s+/u, '').trim());
}

function summarize(content) {
  const compact = String(content).replace(/^#{1,6}\s+.*$/gmu, '').replace(/[ `*_]/gu, '').replace(/\s+/gu, ' ')
    .trim();
  if (compact.length <= MAX_SUMMARY_CHARS) return compact;
  return `${compact.slice(0, MAX_SUMMARY_CHARS - 1)}…`;
}

function scoreChapter(query, path, content, headings) {
  const terms = String(query).toLowerCase().split(/[^a-z0-9_$-]+/gu).filter((term) => term.length >= 3);
  if (terms.length === 0) return 1;
  const haystack = `${path} ${content} ${headings.join(' ')}`.toLowerCase();
  return terms.filter((term) => haystack.includes(term)).length / terms.length;
}

function fingerprint(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}

function unavailableResult(message, diagnostics = []) {
  return {
    root: null,
    source: HANDBOOK_SOURCE,
    formats: ['md', 'xml'],
    capability: 'unavailable',
    freshness: 'unknown',
    count: 0,
    chapters: [],
    blocks: [],
    relations: [],
    diagnostics: [message, ...diagnostics],
  };
}
