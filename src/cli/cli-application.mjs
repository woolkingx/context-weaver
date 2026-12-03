import { CliRuntime } from './cli-runtime.mjs';
import { ErrorObject } from '../errors/error-object.mjs';
import { FileOwnerError } from '../data/file/files-owner.mjs';
import { SqlNotAllowedError } from '../data/sql/sql-guard.mjs';
import { getRecoveryHint } from '../errors/error-registry.mjs';
import {
  CLI_MODULE_SET, getServiceModule, payloads, validateRequest,
} from '../api/tools.schema.mjs';
import { CliArgvParser } from './cli-argv.mjs';

const RPC_MESSAGES = Object.freeze({
  '-32700': 'Parse error',
  '-32600': 'Invalid Request',
  '-32601': 'Method not found',
  '-32602': 'Invalid params',
  '-32603': 'Internal error',
  '-32000': 'Domain operation failed',
});

const DOMAIN_RECOVERY = Object.freeze({
  SYMBOL_AMBIGUOUS: 'Use a canonical address or a file-qualified symbol.',
  SYMBOL_NOT_FOUND: 'Verify the symbol or file path exists within --seed scope (try increasing --up-levels / --expand-depth, or inspect node_rows via ctx sql --seed <path>).',
  SYMBOL_NOT_CALLABLE: 'Select a callable method or function for both endpoints.',
  OWNER_LOAD_FAILED: 'Check --seed path, --up-levels / --expand-depth, or run ctx cache refresh.',
  SQL_QUERY_ERROR: 'Verify table/column names with PRAGMA table_info(node_rows) or PRAGMA table_info(edge_rows); see ctx help --full for examples.',
  START_OUT_OF_RANGE: 'Pass a --start line within the file line count.',
  INVALID_RANGE: 'Ensure --start and --end are positive integers with --start <= --end.',
  NOT_FILE: 'Select a regular file path rather than a directory.',
  MISSING_PATH: 'Provide a relative file path.',
  ABSOLUTE_PATH: 'Pass a relative path inside the project root instead of an absolute path.',
  UNDECLARED_GLOBAL_PATH: 'Select a project-relative path or declare the global skill root in config.',
  SOURCE_ROOT_NOT_ADMITTED: 'Select a path within the admitted project root and owner scope.',
  GIT_UNAVAILABLE: 'Install Git or use an explicitly non-Git root.',
  GIT_TIMEOUT: 'Check the repository/worktree and retry.',
  OUTSIDE_CWD: 'Select a relative path within the project root.',
  FILTERED_PATH: 'Select a non-excluded path or adjust .gitignore.',
  ROOT_NOT_FOUND: 'Provide an existing project root directory.',
  'config.source.json': 'Correct the JSON in the reported configuration file.',
  'config.source.validation': 'Correct configuration values against config.schema.json.',
  'config.environment.value': 'Correct the configuration environment value and retry.',
});

export class CliApplication {
  constructor({
    stdout,
    stderr,
    runtimeFactory,
    runtimePorts,
  } = {}) {
    this.stdout = stdout;
    this.stderr = stderr;
    this.runtimeFactory = runtimeFactory;
    this.runtimePorts = runtimePorts;
    if (!stdout || !stderr) throw new TypeError('CliApplication requires injected output ports.');
  }

  #runtimes = [];

  async run({ args = [], text } = {}) {
    this.#runtimes = [];
    let message;
    let response;
    if (text !== undefined) {
      try {
        message = JSON.parse(text);
      } catch {
        response = rpcError({ id: null, code: -32700 });
      }
    } else {
      try {
        message = CliArgvParser.parse({ args });
      } catch (error) {
        response = rpcError({
          id: 1,
          code: error.rpcCode ?? -32603,
          data: error.rpcCode ? { details: [error.message], recovery_hint: 'Use ctx help --full for method names and named params.' } : undefined,
        });
      }
    }
    if (response === undefined) {
      response = await this.dispatch({
        message, quiet: text !== undefined || args.includes('--quiet') || args.includes('-q'),
      });
    }
    if (response !== undefined) {
      await new Promise((resolve, reject) => {
        this.stdout.write(`${JSON.stringify(response)}\n`, (error) => (error ? reject(error) : resolve()));
      });
    }
    const runtimes = this.#runtimes.splice(0, this.#runtimes.length);
    await Promise.allSettled(runtimes.map((rt) => rt.flushDeferred?.()));
    return 0;
  }

  async dispatch({ message, quiet = true }) {
    if (!Array.isArray(message)) return this.#invoke({ message, quiet });
    if (message.length === 0) return rpcError({ id: null, code: -32600 });
    const responses = [];
    for (const request of message) {
      const response = await this.#invoke({ message: request, quiet });
      if (response !== undefined) responses.push(response);
    }
    return responses.length ? responses : undefined;
  }

  async #invoke({ message, quiet }) {
    try {
      validateRequest({ message });
    } catch {
      return rpcError({ id: null, code: -32600 });
    }
    const hasId = Object.hasOwn(message, 'id');
    const id = hasId ? message.id : null;
    const reply = (response) => (hasId ? response : undefined);
    if (!Object.hasOwn(payloads, message.method)) return reply(rpcError({ id, code: -32601 }));
    const [target, method] = message.method.split('.');
    let runtime;
    let encoding = false;
    try {
      const options = {
        ...this.runtimePorts, command: target, quiet, stderr: this.stderr,
      };
      runtime = this.runtimeFactory ? this.runtimeFactory(options) : new CliRuntime(options);
      this.#runtimes.push(runtime);
      const rawParams = message.params && typeof message.params === 'object' && !Array.isArray(message.params)
        ? { ...message.params }
        : message.params;
      let root = null;
      let resolution = null;
      if (rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)) {
        ({ root, resolution } = runtime.call.worktree.resolveInvocation({ root: rawParams.root, payload: rawParams }));
        if (typeof root === 'string') {
          inferSeed({ method: message.method, params: rawParams, config: runtime.getConfig(root) });
        }
      }
      let payload;
      try {
        payload = payloads[message.method](rawParams ?? {}).$withDefaults().$toDict();
      } catch (error) {
        const details = (error.errors ?? [error]).map((entry) => entry.message);
        const missingSeed = details.some((msg) => /\bseed\b/i.test(msg));
        return reply(rpcError({
          id,
          code: -32602,
          data: {
            details,
            recovery_hint: missingSeed
              ? 'Pass --seed <path> (e.g. --seed src/data or --seed .) or set local.defaultSeed in config; see ctx help --full.'
              : 'Use the named params shown by ctx help --full.',
          },
        }));
      }
      if (root === null) {
        ({ root, resolution } = runtime.call.worktree.resolveInvocation({ root: payload.root, payload }));
      }
      let result = root;
      if (typeof root === 'string') {
        payload.root = root;
        if (CLI_MODULE_SET.has(target) && !runtime.isModuleEnabled({ module: target, root })) {
          runtime.failCommand({ error: { code: 'MODULE_DISABLED' } });
          return reply(rpcError({
            id,
            code: -32601,
            data: { code: 'MODULE_DISABLED', root, recovery_hint: `Enable modules.${target} in project or user configuration, then retry.` },
          }));
        }
        const module = await import(`../../${getServiceModule(target)}`);
        const Owner = module[`${capitalize(target)}Service`];
        if (typeof Owner !== 'function' || typeof Owner.prototype[method] !== 'function') {
          runtime.failCommand({ error: { code: 'OWNER_NOT_FOUND' } });
          return reply(rpcError({ id, code: -32601, data: { code: 'OWNER_NOT_FOUND', recovery_hint: 'Restore the registered domain class and retry.' } }));
        }
        const owner = new Owner({ runtime, dataService: runtime.dataService });
        result = await owner[method](payload);
        if (result && typeof result === 'object' && !Array.isArray(result) && resolution) {
          result.root ??= root;
          result.rootNote ??= resolution.note;
        }
      }
      encoding = true;
      const serialized = JSON.stringify(result, (key, value) => {
        if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('A domain result contains a non-JSON number.');
        return value;
      });
      if (serialized === undefined) throw new TypeError('A domain method returned no JSON result.');
      const response = { jsonrpc: '2.0', id, result: JSON.parse(serialized) };
      runtime.finishCommand();
      return reply(response);
    } catch (error) {
      runtime?.failCommand({ error: runtime.errorFields(error) });
      return reply(encoding ? rpcError({ id, code: -32603 }) : domainError({ id, error }));
    }
  }
}

function rpcError({ id, code, data }) {
  return { jsonrpc: '2.0', id, error: { code, message: RPC_MESSAGES[code], ...(data ? { data } : {}) } };
}

function domainError({ id, error }) {
  const known = (error instanceof ErrorObject && error.code !== 'UNKNOWN_ERROR')
    || error instanceof FileOwnerError || error instanceof SqlNotAllowedError
    || Object.hasOwn(DOMAIN_RECOVERY, error?.code ?? '');
  if (!known) return rpcError({ id, code: -32603 });
  const context = { ...(error.context ?? error.metadata), ...(typeof error.path === 'string' ? { path: error.path } : {}) };
  const safeContext = Object.fromEntries(['cwd', 'root', 'path', 'operation', 'reason', 'systemCode']
    .filter((key) => ['string', 'number', 'boolean'].includes(typeof context[key]))
    .map((key) => [key, context[key]]));
  return rpcError({
    id,
    code: -32000,
    data: {
      code: error.code,
      ...safeContext,
      recovery_hint: (Object.hasOwn(DOMAIN_RECOVERY, error.code) ? DOMAIN_RECOVERY[error.code] : undefined)
        ?? (error instanceof SqlNotAllowedError ? 'Use one read-only SELECT/WITH query or an admitted introspection PRAGMA.' : error.recovery_hint ?? getRecoveryHint(error.code)),
    },
  });
}

function inferSeed({ method, params, config }) {
  if (!params || typeof params !== 'object' || params.seed) return;
  if (method === 'sql.query') {
    if (Array.isArray(params.owners) && !params.owners.includes('codebase')) {
      params.seed = '.';
      return;
    }
  } else if (method === 'codebase.searchText') {
    if (typeof params.path === 'string' && params.path.trim()) {
      params.seed = params.path.trim();
      return;
    }
  } else if (method === 'codebase.findCallPath') {
    if (typeof params.from === 'string' && (params.from.includes('/') || params.from.includes('::'))) {
      params.seed = params.from;
      return;
    }
  } else if (method.startsWith('codebase.') && typeof params.symbol === 'string') {
    if (params.symbol.includes('/') || params.symbol.includes('::')) {
      params.seed = params.symbol;
      return;
    }
  }
  const defaultSeed = config?.values?.local?.defaultSeed;
  if (typeof defaultSeed === 'string' && defaultSeed.trim()) {
    params.seed = defaultSeed.trim();
  }
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export default CliApplication;
