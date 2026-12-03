import { CodebaseImplementation } from './codebase-implementation.mjs';
import { GraphViews } from './graph/graph-views.mjs';
import { CodebaseSearch } from './search.mjs';

export class CodebaseService {
  #graph;

  constructor({ runtime, dataService }) {
    this.runtime = runtime;
    this.dataService = dataService;
    this.#graph = new GraphViews({ runtime, dataService });
  }

  async searchText(payload = {}) {
    const root = payload.root ?? this.runtime.cwd();
    const {
      seed = null, upLevels = null, expandDepth = null, maxFiles = null, noCache = null,
    } = payload;
    this.#begin(root);
    return this.dataService.withProjectionSession({
      root,
      owners: ['codebase'],
      seed,
      upLevels,
      expandDepth,
      maxFiles,
      noCache,
      callback: (session) => {
        session.assertOwnersLoaded({ requiredOwners: ['codebase'] });
        const result = new CodebaseSearch({ session }).run({ ...payload, root });
        const local = session.localScope?.();
        return local ? { ...result, local } : result;
      },
    });
  }

  async readLines(payload = {}) {
    return this.#withImplementation(payload, (impl) => impl.slice(payload));
  }

  async getStructure(payload) {
    return this.#graph.getStructure(payload);
  }

  async findCallers(payload) {
    return this.#graph.findCallers(payload);
  }

  async findCallees(payload) {
    return this.#graph.findCallees(payload);
  }

  async getDependencies(payload) {
    return this.#graph.getDependencies(payload);
  }

  async getDependents(payload) {
    return this.#graph.getDependents(payload);
  }

  async getDataFlow(payload) {
    return this.#graph.getDataFlow(payload);
  }

  async findCallPath(payload) {
    return this.#graph.findCallPath(payload);
  }

  #withImplementation(payload, callback) {
    const root = payload.root ?? this.runtime.cwd();
    const target = payload.path ?? payload.targetPath ?? null;
    this.#begin(root);
    const scopePaths = target && !target.startsWith('/') && !target.includes('..') ? [target] : [];
    return this.dataService.withFileOwner({
      root,
      scopePaths,
      callback: (fileSession) => callback(new CodebaseImplementation({
        config: fileSession.config,
        projectionSession: fileSession,
      })),
    });
  }

  #begin(root) {
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root, module: 'codebase' });
  }
}
