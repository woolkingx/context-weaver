import path from 'node:path';
import { normalizeRoot } from '../worktree/normalize-root.mjs';

import { parseFrontmatter } from './frontmatter.mjs';
import { DEFAULT_IGNORE_NAMES } from '../data/file/file-scan.mjs';
import { SkillPathResolver } from '../config/skill-paths.mjs';

export class SkillCoordinateExtractor {
  static async extract({
    root, queryText = '', includeGlobal = true, globalSkillSources = null, config = null,
    admittedFiles = [], admittedContents = new Map(),
  } = {}) {
    const repoRoot = normalizeRoot(root);
    if (!config?.values || !(admittedContents instanceof Map)) {
      throw Object.assign(new TypeError('Skill extraction requires admitted config and contents.'), { code: 'SKILL_INPUT_REQUIRED' });
    }
    const configuredGlobalSources = globalSkillSources
      ?? SkillPathResolver.getSkillSources({ projectRoot: repoRoot, config }).slice(1);
    const skillSources = [
      SkillPathResolver.getProjectSkillSource({ projectRoot: repoRoot }),
      ...(includeGlobal ? configuredGlobalSources : []),
    ];
    const skills = [];
    const seen = new Set();
    const maxDepth = config.values.maxSkillScanDepth;
    for (const source of skillSources) {
      const sourceRoot = path.resolve(source.absolutePath);
      const skillFiles = admittedFiles
        .filter((file) => path.resolve(file.root_id) === sourceRoot && path.posix.basename(file.path) === 'SKILL.md')
        .filter((file) => {
          const segments = file.path.split('/');
          const parentSegments = segments.slice(0, -1);
          return parentSegments.length <= maxDepth
            && !parentSegments.some((segment) => DEFAULT_IGNORE_NAMES.has(segment));
        })
        .sort((left, right) => left.path.localeCompare(right.path));
      for (const file of skillFiles) {
        const contentKey = `${file.root_id}\0${file.path}`;
        if (!admittedContents.has(contentKey)) {
          throw Object.assign(new Error(`Admitted Skill content is missing: ${file.root_id}/${file.path}`), { code: 'SKILL_ADMITTED_CONTENT_MISSING' });
        }
        const content = admittedContents.get(contentKey);
        const metadata = parseFrontmatter(content);
        const summary = firstHeading(content);
        const name = metadata.name || path.posix.basename(path.posix.dirname(file.path));
        const skill = {
          name,
          root_id: file.root_id,
          relativePath: file.path,
          content,
          path: SkillPathResolver.buildSkillPath({ source, relativePath: file.path }),
          title: summary || name,
          description: metadata.description || '',
          summary,
          scope: source.scope,
          procedureHeadings: procedureHeadings(content),
        };

        // 同名 skills 只保留 project 的優先來源 (同名 global 重複會干擾後續查詢/owner 邏輯).
        if (source.scope === 'project' || !seen.has(name)) {
          if (source.scope !== 'project' && seen.has(name)) {
            continue;
          }
          seen.add(name);
          skills.push({
            ...skill,
            score: scoreSkill(skill, queryText),
          });
        }
      }
    }

    skills.sort((left, right) => right.score - left.score || left.name.localeCompare(right.name));

    return {
      root: skills.length > 0 ? (includeGlobal ? 'skills+global' : 'skills') : null,
      count: skills.length,
      skills,
    };
  }
}

function firstHeading(content) {
  const line = content.split(/\r?\n/).find((value) => value.startsWith('# '));
  return line ? line.replace(/^#\s+/, '') : '';
}

function procedureHeadings(content) {
  return content
    .split(/\r?\n/)
    .filter((line) => /^#{2,4}\s+/.test(line))
    .map((line) => line.replace(/^#{2,4}\s+/, '').trim())
    .filter(Boolean);
}

function scoreSkill(skill, queryText) {
  const tokens = normalizeTokens(queryText);
  if (tokens.length === 0) return 1;
  const haystack = normalizeTokens([
    skill.name,
    skill.title,
    skill.description,
    skill.summary,
    skill.procedureHeadings.join(' '),
  ].join(' '));
  if (haystack.length === 0) return 0;
  const matches = tokens.filter((token) => haystack.includes(token)).length;
  return matches === 0 ? 0 : matches / tokens.length;
}

function normalizeTokens(value) {
  return String(value ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter(Boolean);
}
