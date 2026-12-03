import { AuditLogger, defaultAuditLogPath } from '../audit/audit-logger.mjs';

const SQLITE_WARNING = /SQLite is an experimental feature/u;

export function installRuntimeWarningPolicy({
  auditLogger = null,
} = {}) {
  let logger = auditLogger;
  process.removeAllListeners('warning');
  process.on('warning', (warning) => {
    try {
      logger ??= new AuditLogger({ logPath: defaultAuditLogPath(), base: { component: 'runtime' } });
      logger.event('runtime.warning', {
        level: 'warn',
        warning: { name: warning.name, message: warning.message },
      });
    } catch {
      // Warning audit is optional; invalid call configuration belongs to the RPC boundary.
    }
    if (warning.name === 'ExperimentalWarning' && SQLITE_WARNING.test(warning.message)) return;
    process.stderr.write(`${warning.name}: ${warning.message}\n`);
  });
}

installRuntimeWarningPolicy();
