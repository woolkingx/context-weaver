import { basename, resolve as pathResolve } from 'node:path';
import { SkillCoordinateExtractor } from './skill-coordinate-extractor.mjs';
import { FileOwner } from '../data/file/files-owner.mjs';
import { SkillPathResolver } from '../config/skill-paths.mjs';
import { ConfigOwner } from '../config/config-loader.mjs';
import { ownerManifest, sha256Text } from '../data/cache/source-fingerprint.mjs';

const SECTION_RE = /^## .+/m;
export const SKILLS_PRODUCER_GENERATION = 'skills-file-v2';

export async function admitInput({ root, config = null } = {}) {
  const cwd = pathResolve(root);
  const resolvedConfig = config ?? new ConfigOwner().resolve({ root: cwd });
  await FileOwner.forRoot(cwd);
  const files = [];
  const policyInputs = [];
  const extraInputs = [];
  const admittedContents = new Map();
  const sources = SkillPathResolver.getSkillSources({ projectRoot: cwd, config: resolvedConfig });
  for (const source of sources) {
    let fsx;
    try {
      fsx = await FileOwner.forRoot(source.absolutePath);
    } catch (error) {
      if (error.code !== 'ROOT_NOT_FOUND') throw error;
      extraInputs.push(`skill-source-missing:${source.scope}:${source.absolutePath}:${source.pathPrefix}`);
      continue;
    }
    policyInputs.push(...await fsx.inputMetadataForFingerprint());
    const sourceFiles = await fsx.listAdmittedFiles({
      maxFiles: Infinity,
      withMtime: true,
      acceptExtension: (extension) => extension === 'md',
    });
    for (const file of sourceFiles.files) {
      if (basename(file.path) !== 'SKILL.md') continue;
      const content = await fsx.readText(file.path);
      admittedContents.set(`${fsx.root}\0${file.path}`, content);
      files.push({
        root_id: fsx.root, path: file.path, mtimeMs: file.mtimeMs, size: file.size ?? Buffer.byteLength(content), sha256: sha256Text(content),
      });
    }
    extraInputs.push(`skill-source:${source.scope}:${source.absolutePath}:${source.pathPrefix}`);
  }
  return {
    manifest: ownerManifest({
      fileSet: { files },
      policyInputs,
      extraInputs,
      producerGeneration: SKILLS_PRODUCER_GENERATION,
    }),
    config: resolvedConfig,
    globalSkillSources: sources.slice(1),
    admittedContents,
  };
}

export async function produce({ root, input } = {}) {
  const cwd = pathResolve(root);
  if (!input?.manifest) {
    throw Object.assign(new TypeError('Skill producer requires admitted owner input.'), { code: 'OWNER_INPUT_REQUIRED' });
  }
  const admittedInput = input;
  const result = await SkillCoordinateExtractor.extract({
    root: cwd,
    config: admittedInput.config,
    globalSkillSources: admittedInput.globalSkillSources,
    admittedFiles: admittedInput.manifest.files,
    admittedContents: admittedInput.admittedContents,
  });
  const blocks = [];

  for (const skill of result.skills ?? []) {
    const scope = skill.scope ?? 'project';
    const { name } = skill;
    const filePath = skill.path;

    const body = skill.content;

    const header = scope === 'global' ? `[global] ${filePath}` : filePath;
    const content = `${header}\n${body}`.slice(0, 800) || skill.description || '';
    const sections = splitSections(body);
    const structure = {
      kind: 'skill',
      scope,
      path: filePath,
      content,
      sections: {},
    };
    for (let i = 0; i < sections.length; i++) {
      const heading = sections[i].match(/^#{1,4}\s+(.+)/m)?.[1]?.trim() ?? `section-${i}`;
      structure.sections[pathKey(heading)] = {
        heading,
        content: sections[i].slice(0, 400),
      };
    }
    const sourcePath = structure.path.replace(/^global:/, '');
    const manifestFile = admittedInput.manifest.files.find((file) => (
      file.root_id === skill.root_id && file.path === skill.relativePath
    ));
    if (!manifestFile) throw new Error(`Skill producer emitted a source outside FileOwner admission: ${structure.path}`);
    blocks.push({
      root_id: manifestFile.root_id,
      filePath: manifestFile.path,
      fingerprint: manifestFile.sha256,
      content_hash: manifestFile.sha256,
      mtime_ms: manifestFile.mtimeMs,
      size: manifestFile.size,
      value: {
        name,
        scope,
        path: sourcePath,
        content: structure.content,
        sections: structure.sections,
      },
    });
  }
  return {
    blocks, blockPaths: blocks.map((block) => block.filePath),
  };
}

function pathKey(value) {
  return String(value).replace(/[^A-Za-z0-9_$:-]+/g, '_').replace(/^_+|_+$/g, '') || 'section';
}

function splitSections(content) {
  if (!content) return [];
  const lines = content.split(/\r?\n/);
  const sections = [];
  let current = [];

  for (const line of lines) {
    if (SECTION_RE.test(line) && current.length > 0) {
      const text = current.join('\n').trim();
      if (text) sections.push(text);
      current = [line];
    } else {
      current.push(line);
    }
  }
  const last = current.join('\n').trim();
  if (last) sections.push(last);
  return sections;
}
