import { ErrorObject } from '../errors/error-object.mjs';
import { Loader, ObjectTree } from '../schema/schema2object.mjs';
import schema from './tools.schema.json' with { type: 'json' };

// Read the canonical RPC2 method definitions; params are used unchanged.
const rootLoader = new Loader(schema);
const apiRequest = rootLoader.resolve('#/definitions/ApiRequest').node;
const methodEntries = apiRequest.oneOf.map(({ $ref }) => {
  const { node, loader } = rootLoader.resolve($ref);
  const declarations = node.allOf.map((part) => (part.$ref ? loader.resolve(part.$ref).node : part))
    .filter((part) => typeof part.properties?.method?.const === 'string' && part.properties?.params);
  if (declarations.length !== 1) throw new TypeError(`Expected one method/params declaration: ${$ref}`);
  const declaration = declarations[0].properties;
  const identity = declaration.method.const;
  if (identity.split('.').length !== 2) throw new TypeError(`Invalid target.method identity: ${identity}`);
  const metadata = Object.fromEntries(['description', 'help', 'usage', 'output', 'disabled']
    .filter((key) => Object.hasOwn(node, key)).map((key) => [key, node[key]]));
  return [identity, { ...declaration.params, ...metadata }];
});
if (new Set(methodEntries.map(([name]) => name)).size !== methodEntries.length) throw new TypeError('Duplicate API method identity.');
const targets = new Map();
for (const [identity, spec] of methodEntries) {
  const [target, method] = identity.split('.');
  if (!targets.has(target)) targets.set(target, []);
  targets.get(target).push([method, Object.freeze(spec)]);
}

// Existing derived interfaces for CLI/help/tool graph; no new schema format.
export const TOOLS_SCHEMA = Object.freeze(Object.fromEntries([...targets].map(([target, methods]) => [target, Object.freeze(Object.fromEntries(methods))])));
export const payloads = Object.freeze(Object.fromEntries(methodEntries.map(([identity, params]) => [
  identity, (input) => ObjectTree.from(input, params, rootLoader),
])));

const ownerIds = Object.freeze(['rules', 'skills', 'handbook', 'codebase']);

// ─── Owner & Module Constants ─────────────────────────────────────────────────

export const RUNTIME_OWNERS = Object.freeze(ownerIds);
export const CACHE_OWNERS = Object.freeze(ownerIds);
export const DEFAULT_CACHE_OWNERS = CACHE_OWNERS;
export const CLI_MODULES = Object.freeze(['rule', 'skill', 'handbook', 'codebase']);
export const CLI_MODULE_SET = new Set(CLI_MODULES);

// ─── Schema Errors ────────────────────────────────────────────────────────────

export class ToolSchemaError extends ErrorObject {
  constructor(message, code = 'TOOL_SCHEMA_ERROR', metadata = {}) {
    super({
      code, message, cause: metadata.cause ?? null, context: metadata,
    });
    this.name = 'ToolSchemaError';
    this.metadata = metadata;
  }
}

// ─── Schema Accessors ─────────────────────────────────────────────────────────

export function getMethodSpec(target, methodName) {
  if (!Object.hasOwn(TOOLS_SCHEMA, target) || !Object.hasOwn(TOOLS_SCHEMA[target], methodName)) return null;
  return TOOLS_SCHEMA[target][methodName];
}

export function validateRequest({ message }) {
  ObjectTree.from(message, { $ref: '#/definitions/Request' }, rootLoader);
  if (typeof message.id === 'number' && !Number.isFinite(message.id)) {
    throw new TypeError('The request id cannot be represented as a JSON number.');
  }
}

export function getServiceModule(target) {
  if (target === 'help') return 'src/cli/help-text.mjs';
  if (target === 'sql' || target === 'cache') return `src/data/${target}/${target}-service.mjs`;
  if (CLI_MODULE_SET.has(target)) return `src/${target}/${target}-service.mjs`;
  return null;
}

// ─── Owner Validation ─────────────────────────────────────────────────────────

export function validateOwners(owners, { scope = 'runtime' } = {}) {
  const valid = new Set(scope === 'cache' ? CACHE_OWNERS : RUNTIME_OWNERS);
  const invalid = owners.filter((owner) => !valid.has(owner));
  if (invalid.length) throw new ToolSchemaError(`Unknown ${scope} owner(s): ${invalid.join(', ')}`, 'INVALID_OWNER', { invalid, scope });
  return owners;
}

// ─── Graph Projection ─────────────────────────────────────────────────────────

export function toolActionGraph() {
  const nodes = [];
  const edges = [];
  for (const [target, methods] of Object.entries(TOOLS_SCHEMA)) {
    const targetNode = `ctx.tool.target.${target}`;
    nodes.push({ name: targetNode, structure: { kind: 'target', content: target }, behavior: {} });
    for (const [methodName, spec] of Object.entries(methods)) {
      const methodNode = `ctx.tool.method.${target}.${methodName}`;
      nodes.push({
        name: methodNode,
        structure: {
          kind: 'method',
          doc: spec.description,
          input: Object.fromEntries(Object.entries(spec.properties).map(([name, property]) => [name, property.type])),
          output: spec.output,
        },
        behavior: {},
      });
      edges.push({ frompath: `${targetNode}#behavior.methods`, topath: `${methodNode}#structure` });
    }
  }
  return { nodes, edges };
}
