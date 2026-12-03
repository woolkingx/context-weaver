import { AuditLogger, defaultAuditLogPath, errorFields } from '../audit/audit-logger.mjs';
import { ConfigOwner } from '../config/config-loader.mjs';
import { isProjectContainer, normalizeRoot as sharedNormalizeRoot } from '../worktree/normalize-root.mjs';
import { Worktree } from '../worktree/worktree.mjs';
import { ErrorObject } from '../errors/error-object.mjs';
import { CommandTimer } from './command-timer.mjs';
import { UnifiedDataService } from '../data/unified-data-service.mjs';

export class CliRuntime {
  #deferredTasks = [];

  constructor({
    command,
    quiet = false,
    stderr,
    cwd,
    env,
    home,
    configOwner = new ConfigOwner(),
    toolsApi = null,
    dataService = null,
    projectionSession = null,
    worktree = null,
  }) {
    this.command = command;
    this.quiet = Boolean(quiet);
    this.stderr = stderr;
    this.ports = Object.freeze({ cwd, env });
    this.env = env;
    if (!stderr || typeof cwd !== 'function' || !env) {
      throw new TypeError('CliRuntime requires injected runtime ports.');
    }
    this.call = Object.freeze({ worktree: worktree ?? new Worktree({ cwd: cwd(), env }) });
    this.cwd = () => this.call.worktree.cwd;
    this.home = home;
    this.configOwner = configOwner;
    this.dataService = dataService ?? toolsApi ?? new UnifiedDataService({ runtime: this });
    this.projectionSession = projectionSession;
    this.activeAuditContext = { command, cwd: cwd() };
    this.commandStartedAt = null;
    this.commandFinished = false;
    this.errorFields = errorFields;
    this.progressEvents = [];
    this.timer = new CommandTimer({
      progress: (step, fields) => this.progress(step, fields),
      failCommand: (fields) => this.failCommand(fields),
    });
  }

  get toolsApi() {
    return this.dataService;
  }

  deferTask(task) {
    if (typeof task === 'function' || (task && typeof task.then === 'function')) {
      this.#deferredTasks.push(task);
    }
  }

  async flushDeferred() {
    if (this.#deferredTasks.length === 0) return;
    const tasks = this.#deferredTasks.splice(0, this.#deferredTasks.length);
    await Promise.allSettled(tasks.map((task) => (typeof task === 'function' ? task() : task)));
  }

  setAuditContext(fields) {
    this.activeAuditContext = { ...this.activeAuditContext, ...fields };
  }

  auditEvent(event, fields = {}) {
    this.auditLogger?.event(event, { ...this.activeAuditContext, ...fields });
  }

  progress(step, fields = {}) {
    this.auditEvent('ctx.progress', { step, ...fields });
    const safeFields = Object.fromEntries(Object.entries(fields)
      .filter(([, value]) => value !== undefined && value !== null && typeof value !== 'object'));
    this.progressEvents.push({
      step,
      ...safeFields,
      elapsed_ms: this.commandStartedAt === null ? 0 : Math.round(performance.now() - this.commandStartedAt),
    });
    if (this.quiet || this.env.CTX_PROGRESS === '0') return;
    const details = Object.entries(safeFields)
      .map(([key, value]) => `${key}=${value}`)
      .join(' ');
    this.stderr.write(`[ctx] ${step}${details ? ` ${details}` : ''}\n`);
  }

  startCommand(fields = {}) {
    this.setAuditContext(fields);
    if (this.commandStartedAt !== null) return;
    this.commandStartedAt = performance.now();
    this.progressEvents = [];
    this.timer.commandTimedOut = false;
    this.auditEvent('ctx.command.start');
  }

  finishCommand(fields = {}) {
    if (this.commandFinished) return;
    if (this.commandStartedAt === null) this.startCommand();
    this.commandFinished = true;
    this.timer.stopHeartbeat();
    this.auditEvent('ctx.command.end', {
      duration_ms: Math.round(performance.now() - this.commandStartedAt),
      exit_code: 0,
      ...fields,
    });
  }

  failCommand(fields = {}) {
    if (this.commandFinished) return;
    if (this.commandStartedAt === null) this.startCommand();
    this.commandFinished = true;
    this.timer.stopHeartbeat();
    this.auditEvent('ctx.command.error', {
      level: 'error',
      duration_ms: Math.round(performance.now() - this.commandStartedAt),
      ...fields,
    });
  }

  fail(message, { code = 'CLI_COMMAND_ERROR', context = {} } = {}) {
    throw new ErrorObject({ code, message: String(message).trim(), context: { command: this.command, ...context } });
  }

  withTimeout(operation, options) {
    this.timer.sync({
      commandStartedAt: this.commandStartedAt, progressEvents: this.progressEvents, quiet: this.quiet, env: this.env,
    });
    return this.timer.withTimeout(operation, options);
  }

  get commandTimedOut() {
    return this.timer.commandTimedOut;
  }

  get commandTimeoutMs() {
    return this.timer.commandTimeoutMs;
  }

  observation(options) {
    this.timer.sync({
      commandStartedAt: this.commandStartedAt, progressEvents: this.progressEvents, quiet: this.quiet, env: this.env,
    });
    return this.timer.observation(options);
  }

  // `modules.<name>` in the configuration is the switch of a semantic module.
  isModuleEnabled({ module, root = this.activeAuditContext.root ?? this.cwd() }) {
    return this.getConfig(root).values.modules?.[module] !== false;
  }

  assertValidProjectRoot(root) {
    if (isProjectContainer(root)) {
      this.fail(
        `ctx: "${root}" looks like a project container (multiple repos inside, no project sentinel at root).\n`
        + 'Run ctx from inside a specific project, e.g.:\n'
        + `  ctx sql "..." --root "${root}/<project-name>"\n`,
        { context: { root, operation: 'admit', reason: 'PROJECT_CONTAINER' } },
      );
    }
  }

  getConfig(root = this.activeAuditContext.root ?? this.cwd()) {
    const normalizedRoot = normalizeRoot(root);
    if (this.config?.root === normalizedRoot) return this.config;
    return this.activateConfig(normalizedRoot);
  }

  activateConfig(root) {
    const config = this.configOwner.resolve({
      root,
      env: this.env,
      ...(this.home ? { home: this.home } : {}),
    });
    this.config = config;
    this.auditLogger = new AuditLogger({
      logPath: defaultAuditLogPath(new Date(), config.paths),
      base: { command: this.command, cwd: this.ports.cwd() },
    });
    this.activeAuditContext = { ...this.activeAuditContext, root };
    return config;
  }
}

const normalizeRoot = sharedNormalizeRoot;
