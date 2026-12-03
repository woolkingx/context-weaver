import { SkillImplementation } from './skill-implementation.mjs';

export class SkillService {
  constructor({ runtime, dataService }) {
    this.runtime = runtime;
    this.dataService = dataService;
  }

  async search({ root = this.runtime.cwd(), query = '', limit } = {}) {
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({
      root, module: 'skill', operation: 'search', query,
    });
    return this.#withImplementation(root, (implementation) => implementation.query({ root, query, limit }));
  }

  async read({ root = this.runtime.cwd(), name, into } = {}) {
    if (!name) throw new TypeError('skill.read requires name.');
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({
      root, module: 'skill', operation: 'read', name,
    });
    return this.#withImplementation(root, (implementation) => implementation.load({ root, name, into }), { noCache: true });
  }

  async list({ root = this.runtime.cwd() } = {}) {
    this.runtime.assertValidProjectRoot(root);
    this.runtime.startCommand({ root, module: 'skill', operation: 'list' });
    return this.#withImplementation(root, (implementation) => implementation.list({ root }), { noCache: true });
  }

  #withImplementation(root, callback, { noCache = false } = {}) {
    return this.dataService.withProjectionSession({
      root,
      owners: ['skills'],
      noCache,
      callback: (session) => callback(new SkillImplementation({ projectionSession: session })),
    });
  }
}
