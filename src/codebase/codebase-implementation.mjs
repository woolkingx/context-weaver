import {
  createContextQuery,
  createSensorReport,
} from './context.mjs';
import { ContentSliceError, ContentSliceSensor } from './content-slice-sensor.mjs';
import { ConfigOwner } from '../config/config-loader.mjs';

export class CodebaseImplementation {
  constructor({ config = null, projectionSession = null } = {}) {
    this.config = config;
    this.projectionSession = projectionSession;
  }

  #configFor(root) {
    return this.config?.root === root ? this.config : new ConfigOwner().resolve({ root });
  }

  #contentSliceSensor(root) {
    return new ContentSliceSensor({
      globalSkillSources: this.#configFor(root).values.globalSkillRoots,
      fileOwnerForRoot: (sourceRoot) => this.#sourceOwner(sourceRoot),
    });
  }

  #sourceOwner(root) {
    if (typeof this.projectionSession?.sourceOwnerFor !== 'function') {
      const error = new Error('Codebase service requires a Unified Data Service source capability.');
      error.code = 'UNIFIED_DATA_SERVICE_REQUIRED';
      throw error;
    }
    return this.projectionSession.sourceOwnerFor(root);
  }

  async slice({
    path: rawPath, targetPath, root = process.cwd(), start, startLine, end, endLine, maxChars = null,
  } = {}) {
    const target = rawPath ?? targetPath;
    if (!target) throw new TypeError('codebase.readLines requires path.');
    const sLine = start ?? startLine;
    const eLine = end ?? endLine;
    const resolvedMaxChars = maxChars ?? this.#configFor(root).values.budget?.maxChars ?? 12000;
    const query = createContextQuery({
      intent: 'understand',
      query: target,
      question: { what: target, how: 'slice source evidence' },
      root,
      mode: 'slice',
      budget: { maxChars: resolvedMaxChars },
    });
    const missingContext = [];
    const expansions = [];
    let results = [];
    try {
      const result = await this.#contentSliceSensor(query.root).slice({
        query,
        path: target,
        startLine: sLine,
        endLine: eLine,
        ruleRefs: [],
      });
      results = [result];
      if (result.metadata?.nextStartLine) {
        expansions.push({
          route: 'codebase.readLines',
          path: target,
          query: `${target}:${result.metadata.nextStartLine}-${result.metadata.nextEndLine ?? ''}`,
          reason: `Continue truncated slice at line ${result.metadata.nextStartLine}.`,
        });
      }
    } catch (error) {
      if (!(error instanceof ContentSliceError)) throw error;
      missingContext.push(error.message);
    }
    return createSensorReport({
      query,
      coordinate: { owner: 'codebase' },
      results,
      expansions,
      missingContext,
    });
  }
}
