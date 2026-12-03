import path from 'node:path';

import { ConfigOwner } from './config-loader.mjs';

function toPosix(value) {
  return String(value).split(path.sep).join('/');
}

function normalizeRelativePath(value) {
  return toPosix(String(value || '')).replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

function normalizeGlobalSkillSource({ rawSource, sourceIndex = 0 } = {}) {
  const absolutePath = path.resolve(rawSource.absolutePath ?? '');
  const pathPrefix = normalizeRelativePath(rawSource.pathPrefix ?? `global:${absolutePath}`);
  return {
    absolutePath,
    pathPrefix,
    scope: rawSource.scope ?? 'global',
    sourceIndex,
  };
}

function normalizeGlobalSkillSources({ sources = [] } = {}) {
  return sources
    .filter((entry) => entry && typeof entry.absolutePath === 'string' && entry.absolutePath.length > 0)
    .map((rawSource, sourceIndex) => normalizeGlobalSkillSource({ rawSource, sourceIndex }));
}

function getConfiguredGlobalSkillSources({ projectRoot = process.cwd(), config = null } = {}) {
  const resolvedConfig = config ?? new ConfigOwner().resolve({ root: projectRoot });
  return normalizeGlobalSkillSources({ sources: resolvedConfig.values.globalSkillRoots ?? [] });
}

function getProjectSkillSource({ projectRoot } = {}) {
  const repoRoot = path.resolve(projectRoot ?? process.cwd());
  return {
    absolutePath: path.join(repoRoot, '.claude', 'skills'),
    pathPrefix: '.claude/skills',
    scope: 'project',
    sourceIndex: -1,
  };
}

function getSkillSources({ projectRoot, config = null } = {}) {
  return [
    getProjectSkillSource({ projectRoot }),
    ...getConfiguredGlobalSkillSources({ projectRoot, config }),
  ];
}

function buildSkillPath({ source, relativePath } = {}) {
  const normalizedRelative = normalizeRelativePath(relativePath);
  return normalizedRelative ? `${source.pathPrefix}/${normalizedRelative}` : source.pathPrefix;
}

function resolveSkillPathToLocation({ skillPath, projectRoot, globalSkillSources = null } = {}) {
  const requestedPath = normalizeRelativePath(skillPath ?? '');
  if (!requestedPath) return null;

  const globalSources = normalizeGlobalSkillSources({
    sources: globalSkillSources ?? getConfiguredGlobalSkillSources({ projectRoot }),
  });
  const match = globalSources.find((source) => (
    requestedPath === source.pathPrefix || requestedPath.startsWith(`${source.pathPrefix}/`)
  ));

  if (match) {
    const suffix = requestedPath === match.pathPrefix
      ? ''
      : requestedPath.slice(match.pathPrefix.length + 1);
    return {
      absoluteRoot: match.absolutePath,
      relativePath: suffix,
      scope: match.scope,
      sourceType: 'global',
      pathPrefix: match.pathPrefix,
      path: requestedPath,
    };
  }

  if (requestedPath.startsWith('global:')) return null;
  return {
    absoluteRoot: path.resolve(projectRoot ?? process.cwd()),
    relativePath: requestedPath,
    scope: 'project',
    sourceType: 'project',
    pathPrefix: 'project',
    path: requestedPath,
  };
}

function resolveGlobalSkillLocation(payload = {}) {
  const location = resolveSkillPathToLocation(payload);
  return location?.sourceType === 'global' ? location : null;
}

function resolveSkillAbsolutePath(payload = {}) {
  const location = resolveSkillPathToLocation(payload);
  if (!location) return null;
  if (!location.relativePath) return location.absoluteRoot;
  return path.resolve(location.absoluteRoot, location.relativePath);
}

export const SkillPathResolver = Object.freeze({
  toPosix: ({ value } = {}) => toPosix(value),
  normalizeRelativePath: ({ value } = {}) => normalizeRelativePath(value),
  normalizeGlobalSkillSource,
  normalizeGlobalSkillSources,
  getConfiguredGlobalSkillSources,
  getProjectSkillSource,
  getSkillSources,
  buildSkillPath,
  resolveSkillPathToLocation,
  resolveGlobalSkillLocation,
  resolveSkillAbsolutePath,
});
