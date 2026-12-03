import { execFileSync } from 'node:child_process';
import {
  existsSync, readdirSync, realpathSync, statSync,
} from 'node:fs';
import path from 'node:path';
import { ErrorObject } from '../errors/error-object.mjs';
import { normalizeRoot } from './normalize-root.mjs';

const GIT_TIMEOUT_MS = 10_000;

export class Worktree {
  #invocationCwd;

  #env;

  #detected;

  constructor({ cwd, env = process.env }) {
    this.#invocationCwd = normalizeRoot(cwd);
    this.#env = env;
  }

  get cwd() {
    const result = this.detect({});
    return result.object === 'Worktree' ? result.cwd : undefined;
  }

  detect() {
    this.#detected ??= this.#inspect({ cwd: this.#invocationCwd });
    return this.#detected;
  }

  lastResolution = null;

  resolveRoot({ root, hintPath = null } = {}) {
    if (root) {
      const candidate = path.resolve(this.#invocationCwd, root);
      const scopeDir = existsSync(candidate) && statSync(candidate).isFile()
        ? path.dirname(candidate)
        : candidate;
      const result = this.#inspect({ cwd: scopeDir, preserveScope: true });
      const resolved = result.object === 'Worktree' ? result.cwd : result;
      if (typeof resolved === 'string') {
        this.lastResolution = {
          root: resolved,
          source: 'explicit',
          note: `explicit --root (${resolved})`,
        };
      }
      return resolved;
    }

    const detected = this.detect({});
    if (detected.object === 'Worktree') {
      this.lastResolution = {
        root: detected.cwd,
        source: 'cwd',
        note: `resolved from cwd (${detected.cwd})`,
      };
      return detected.cwd;
    }

    if (detected.object === 'WorktreeList' && typeof hintPath === 'string' && hintPath.trim()) {
      const rawHint = hintPath.includes('::') ? hintPath.split('::')[0] : hintPath;
      const absHint = path.resolve(this.#invocationCwd, rawHint);
      const match = detected.worktrees.find((wt) => {
        const rel = path.relative(wt.cwd, absHint);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      });
      if (match) {
        this.lastResolution = {
          root: match.cwd,
          source: 'target',
          note: `inferred from target path (${match.cwd})`,
        };
        return match.cwd;
      }
    }

    return detected;
  }

  rebasePath({ root, value }) {
    if (typeof value !== 'string' || !value.trim() || typeof root !== 'string') return value;
    const [filePart, ...rest] = value.split('::');
    const abs = path.resolve(this.#invocationCwd, filePart);
    const rel = path.relative(root, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && existsSync(abs)) {
      const posixRel = rel.split(path.sep).join('/');
      return rest.length ? `${posixRel}::${rest.join('::')}` : posixRel;
    }
    return value;
  }

  resolveInvocation({ root, payload = {} } = {}) {
    const hintPath = payload.seed ?? payload.path ?? payload.symbol ?? payload.from ?? null;
    const resolved = this.resolveRoot({ root, hintPath });
    if (typeof resolved !== 'string') return { root: resolved, resolution: null };
    const resolution = this.lastResolution;
    if (resolution?.source === 'target') {
      for (const key of ['seed', 'path', 'symbol', 'from', 'to']) {
        if (typeof payload[key] === 'string') {
          payload[key] = this.rebasePath({ root: resolved, value: payload[key] });
        }
      }
    }
    return { root: resolved, resolution };
  }

  #inspect({ cwd, preserveScope = false }) {
    try {
      if (!statSync(cwd).isDirectory()) throw new TypeError('The selected scope is not a directory.');
      const physicalCwd = realpathSync(cwd);
      const bare = path.join(physicalCwd, '.bare');
      if (existsSync(bare) && !existsSync(path.join(physicalCwd, '.git'))) return this.#registered({ cwd, bare });
      let ancestor = physicalCwd;
      for (;;) {
        const marker = path.join(ancestor, '.git');
        if (existsSync(marker)) {
          if (statSync(marker).isDirectory() && !['HEAD', 'objects', 'commondir'].some((name) => existsSync(path.join(marker, name)))) break;
          const top = this.#git({ cwd: physicalCwd, args: ['rev-parse', '--show-toplevel'] }).replace(/\r?\n$/, '');
          return Object.freeze({ object: 'Worktree', cwd: preserveScope ? cwd : top });
        }
        if (existsSync(path.join(ancestor, 'HEAD')) && existsSync(path.join(ancestor, 'objects')) && existsSync(path.join(ancestor, 'config'))) {
          return this.#registered({ cwd, bare: ancestor });
        }
        const parent = path.dirname(ancestor);
        if (parent === ancestor) break;
        ancestor = parent;
      }

      if (existsSync(bare)) return this.#registered({ cwd, bare });

      const worktrees = [];
      for (const entry of readdirSync(physicalCwd, { withFileTypes: true })) {
        if (!entry.isDirectory() || ['.trash', '.git', '.bare'].includes(entry.name)) continue;
        const child = path.join(physicalCwd, entry.name);
        if (!existsSync(path.join(child, '.git'))) continue;
        const top = this.#git({ cwd: child, args: ['rev-parse', '--show-toplevel'] }).replace(/\r?\n$/, '');
        worktrees.push({ cwd: top, available: true });
      }
      if (worktrees.length === 0) return Object.freeze({ object: 'Worktree', cwd });
      return selectWorktree({ cwd, worktrees });
    } catch (cause) {
      if (cause instanceof ErrorObject) throw cause;
      throw new ErrorObject({
        code: 'WORKTREE_DISCOVERY_FAILED',
        message: `Cannot determine the worktree context for ${cwd}. Check the directory and its Git metadata, or select an accessible worktree with --root.`,
        cause,
        context: { cwd, operation: 'detect', reason: cause.code ?? 'INVALID_WORKTREE' },
      });
    }
  }

  #registered({ cwd, bare }) {
    const output = this.#git({ cwd: bare, args: ['worktree', 'list', '--porcelain', '-z'] });
    const worktrees = output.split('\0\0').filter(Boolean).flatMap((record) => {
      const fields = record.split('\0');
      if (fields.includes('bare')) return [];
      const location = fields.find((field) => field.startsWith('worktree '));
      if (!location) return [];
      const branch = fields.find((field) => field.startsWith('branch '));
      return [{
        cwd: location.slice('worktree '.length),
        ...(branch ? { branch: branch.slice('branch '.length) } : {}),
        available: !fields.some((field) => field === 'prunable' || field.startsWith('prunable ')),
      }];
    });
    return selectWorktree({ cwd, worktrees });
  }

  #git({ cwd, args }) {
    try {
      return execFileSync('git', ['-C', cwd, ...args], {
        env: this.#env,
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (cause) {
      let code = 'WORKTREE_DISCOVERY_FAILED';
      if (cause.code === 'ENOENT') code = 'WORKTREE_GIT_UNAVAILABLE';
      if (cause.code === 'ETIMEDOUT') code = 'WORKTREE_GIT_TIMEOUT';
      throw new ErrorObject({
        code,
        message: `Worktree discovery could not complete for ${cwd}. Check Git availability and repository metadata, then retry or select another worktree with --root.`,
        cause,
        context: { cwd, operation: 'detect', reason: cause.code ?? 'GIT_COMMAND_FAILED' },
      });
    }
  }
}

function selectWorktree({ cwd, worktrees }) {
  const candidates = [...new Map(worktrees.map((entry) => [entry.cwd, entry])).values()]
    .sort((left, right) => left.cwd.localeCompare(right.cwd));
  if (candidates.length === 1 && candidates[0].available) {
    return Object.freeze({ object: 'Worktree', cwd: candidates[0].cwd });
  }
  return Object.freeze({
    object: 'WorktreeList',
    status: 'selection_required',
    scope: Object.freeze({ cwd }),
    worktrees: Object.freeze(candidates.map((candidate) => Object.freeze(candidate))),
    message: candidates.length
      ? 'Select a worktree before running this command.'
      : 'No working tree is available for this repository. Create or select a working tree before running this command.',
    next: Object.freeze({ action: 'select_worktree', option: '--root', value: '<worktree cwd>' }),
  });
}
