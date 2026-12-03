// ─── CLI Argv Projection ──────────────────────────────────────────────────────
//
// The per-method argv keywords (flag, aliases, position, rest) and the usage text
// are properties of the method node in tools.schema.json; nothing is repeated here.
// This file holds only the flags every command shares and reads from that node.

import { TOOLS_SCHEMA, getMethodSpec } from '../api/tools.schema.mjs';

export const GLOBAL_FLAGS = Object.freeze({
  quiet: { flag: '--quiet', aliases: ['-q'], type: 'boolean' },
  json: { flag: '--json', type: 'boolean' },
  root: { flag: '--root', type: 'string' },
});

export function argvOf(methodNode) {
  return Object.fromEntries(Object.entries(methodNode?.properties ?? {})
    .filter(([, property]) => property.flag || Number.isInteger(property.position) || property.rest));
}

export function getUsage(target, method) {
  return TOOLS_SCHEMA[target]?.[method]?.usage ?? 'ctx help';
}

export class CliArgvParser {
  static parse({ args = [] } = {}) {
    const routeArgs = normalizeHelpArgs(args);
    const action = resolveAction(routeArgs);
    if (!action?.method) {
      throw Object.assign(new Error('Use an exact method from ctx help.'), { rpcCode: -32601 });
    }
    return {
      jsonrpc: '2.0',
      id: 1,
      method: `${action.target}.${action.method}`,
      params: parsePayload(getMethodSpec(action.target, action.method), action),
    };
  }
}

function normalizeHelpArgs(args) {
  if (args.length === 0) return ['help'];
  if (args[0] === 'help') return args;
  if (args.includes('--help') || args.includes('-h')) return ['help', ...(args.includes('--full') ? ['--full'] : [])];
  return args;
}

function resolveAction(args) {
  const target = args[0];
  if (!Object.hasOwn(TOOLS_SCHEMA, target)) return null;
  const rest = args.slice(1);
  const methods = Object.keys(TOOLS_SCHEMA[target]);
  const explicitMethod = methods.includes(rest[0]) ? rest[0] : null;
  if (explicitMethod) return { target, method: explicitMethod, rawArgs: rest.slice(1) };
  if (methods.length === 1) return { target, method: methods[0], rawArgs: rest };
  return { target, method: null, rawArgs: rest };
}

function parsePayload(spec, action) {
  const argvMap = argvOf(spec);
  const { rawArgs } = action;
  const payload = {};
  const positional = [];
  const consumedPositionals = new Set();

  let afterEndOfOptions = false;
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (!afterEndOfOptions && arg === '--') {
      afterEndOfOptions = true;
      continue;
    }
    if (!afterEndOfOptions && arg.startsWith('-')) {
      const separator = arg.indexOf('=');
      const flag = separator === -1 ? arg : arg.slice(0, separator);
      const inline = separator === -1 ? undefined : arg.slice(separator + 1);
      if (flag === GLOBAL_FLAGS.root.flag) {
        if (inline !== undefined) {
          if (!inline) throw argumentError('--root requires a non-empty value.');
          payload.root = inline;
        } else if (rawArgs[index + 1] !== undefined && !rawArgs[index + 1].startsWith('-')) {
          payload.root = rawArgs[++index];
        }
        continue;
      }
      if (flag === GLOBAL_FLAGS.json.flag || flag === GLOBAL_FLAGS.quiet.flag || GLOBAL_FLAGS.quiet.aliases.includes(flag)) continue;
      const name = Object.keys(argvMap).find((key) => argvMap[key].flag === flag);
      if (!name) throw argumentError(`Unknown option: ${flag}.`);
      const def = argvMap[name];
      if (def.type === 'boolean') {
        if (inline === undefined || inline === 'true' || inline === '1') payload[name] = true;
        else if (inline === 'false' || inline === '0') payload[name] = false;
        else throw argumentError(`${flag} requires a boolean value.`);
      } else {
        const value = inline ?? rawArgs[++index];
        if (!value || value.startsWith('--') || value === '-q') throw argumentError(`${flag} requires a value.`);
        payload[name] = convertValue(value, def);
      }
    } else positional.push(arg);
  }

  for (const [name, def] of Object.entries(argvMap)) {
    if (!Number.isInteger(def.position) && !def.rest) continue;
    const start = def.position ?? 0;
    const values = def.rest ? positional.slice(start) : [positional[start]];
    if (values.length === 0 || values[0] === undefined) continue;
    if (def.rest) {
      for (let index = start; index < positional.length; index += 1) consumedPositionals.add(index);
    } else {
      consumedPositionals.add(start);
    }
    if (def.rest && def.type === 'string') payload[name] = values.join(' ');
    else payload[name] = def.type === 'array' || def.rest ? values.map((value) => convertValue(value, { ...def, type: 'string' })) : convertValue(values[0], def);
  }

  const unexpected = positional.find((value, index) => !consumedPositionals.has(index));
  if (unexpected !== undefined) throw argumentError(`Unexpected argument: ${unexpected}.`);

  if (payload.owners && typeof payload.owners === 'string') payload.owners = payload.owners.split(',').map((value) => value.trim()).filter(Boolean);
  return payload;
}

function convertValue(value, def) {
  if (def.type === 'integer') {
    const result = Number(value);
    if (!Number.isInteger(result)) throw argumentError(`${value} must be an integer.`);
    return result;
  }
  if (def.type === 'array') return String(value).split(',').map((item) => item.trim()).filter(Boolean);
  return value;
}

function argumentError(message) {
  const error = new Error(message);
  error.rpcCode = -32602;
  return error;
}
