import { normalizeRoot } from '../../worktree/normalize-root.mjs';

export function cacheKeyFor(owner, root) {
  return `${owner}:${normalizeRoot(root)}`;
}
