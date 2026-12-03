# Changelog

This file projects changes for repository readers. The canonical project purpose and architecture remain in [the Handbook](handbook/README.md); this file does not define them.

## 0.3.0 — 2026-12-04

- **Source Layout & Domain Consolidation**:
  - Group product code and runtime schemas under `src/` by domain and data responsibilities (`src/cli`, `src/codebase`, `src/config`, `src/data`, `src/handbook`, `src/rule`, `src/skill`, `src/worktree`, `src/api`, `src/audit`, `src/errors`, `src/schema`); align CLI launchers, resource loading, and tool paths.
  - Quarantine unused legacy CLI presentation files, `world-map`, and the empty duplicate config schema while retaining `TokenBudgetTrimmer`, `DisplayGraph`, and Handbook block contracts.
- **RPC2 Execution & Breaking API Naming**:
  - Execute JSON-RPC 2.0 messages directly on existing domain classes, including IDs, notifications, per-item batch errors, and scoped Worktree selection.
  - Breaking output change: argv and `ctx --rpc2` stdin both return RPC2 envelopes; domain failures no longer use legacy CLI formatting or OS exit codes.
  - Rename methods to describe their behavior (`getStructure`, `findCallers`, `findCallees`, `getDependencies`, `getDependents`, `getDataFlow`, `findCallPath`, `searchText`, `readLines`, `cache.getStatus/refresh/clear/gc`); retire `codebase.relate` / `codebase.token` and their lexical SQL synchronization without legacy aliases.
  - Reject unknown multi-method routes, resolve exact callable identities, and derive bounded call paths through SQL canonical edges rather than substrings.
  - Keep warning audit initialization from preempting recoverable call errors.
- **Smart Root/Seed Inference & Config-Driven Defaults**:
  - Infer `--root` from cwd, target path, or `--seed` with explicit `rootNote` reporting and fallback boundaries (`src/worktree/worktree.mjs`).
  - Move local expansion and cache defaults (`upLevels`, `expandDepth`, `maxFiles`, cache quota) into `src/config/config.schema.json`.
- **Incremental Cache, Compaction (`cache.gc`) & Performance**:
  - Default CLI operations to incremental local cache with `cache.gc` (SQLite `VACUUM`, stale root/retired snapshot pruning, and LRU quota enforcement) deferred cleanly after stdout flush.
  - Eliminate $O(N^2)$ edge re-resolution, scope `FileOwner` to local paths during AST expansion, and consolidate flow methods into `GraphViews`.
- **Native AST Parser Encapsulation**:
  - Encapsulate `resolveImportTargets` per `LanguageParser` subclass (`JsParser`, `TypeScriptParser`, `PythonParser`, `ClangParser`, `RustParser`) and add Rust call extraction so cross-file call resolution stays inside each language parser.

## 0.2.0 — 2026-10-26

- **Handbook Dual-Format Doc-Cache**: `HandbookStore` (`codebase/handbook/unit-block-store.mjs`) encapsulates dual-format parsing for both Obsidian Markdown notes and legacy XML unit blocks into standard JSONB FileBlocks. Handbook documents enter doc-cache for real-time SQL full-text search and are detached from SQLite `node_rows`/`edge_rows` relational projections (ADR-009).
- **Dead Code and Compatibility Shims Elimination**: Quarantined unused abstractions and dead files to `.trash/` (`common/parsers/index.mjs`, `codebase/sensors/ast-roles.mjs`, `codebase/projection/json2md.mjs`, `codebase/lib/schema-registry.mjs`, `codebase/owners/object-owner.mjs`, `codebase/owners/file-cache-pairs.mjs`). Removed 20+ legacy procedural aliases in `token-budget.mjs` and 7 legacy wrappers in `skill-paths.mjs` (ADR-010).
- **Direct Domain Class Architecture**: Streamlined to clean domain classes (`TokenBudgetTrimmer`, `LayeredGraphLayout`, `DisplayGraph`, `HandbookStore`, `SkillPathResolver`, `PERSISTENT_OWNER_DEFINITIONS`) with strict `Target.Method(Payload)` signatures.
- **Dogfooding & Self-Inspection**: Used `ctx` graph queries (`ctx sql`, `ctx codebase dep`, `ctx cache status`) to verify zero circular dependencies, validate dependency flow, and enforce clean architecture boundaries across 164 admitted files.
- **Multi-lingual Native AST Parsers**: Hardened native AST producers (`js.mjs`, `clang.mjs`, `rust.mjs`, `python.mjs`) to uniform object payload interfaces.
- **Testing & Gates**: 27/27 public contract tests passing; all 6 architecture gates green; ESLint 0 errors, 0 warnings.

## 0.1.0 — 2026-09-24

<worktree id="handbook-and-proof-alignment" owner="master" boundary="uncommitted-unpublished">
The Handbook index moved to `handbook/README.md`, with its loader, documentation pointers, sample fixture, and tests aligned to that location. The Handbook evidence-testing block now distinguishes development correctness from release CLI usability. Development proof runs the classified unit, contract, and integration tests; release proof runs one bounded CLI journey matrix with a terminal receipt and timeout failure path. These changes are present in the master worktree; this entry does not claim that they were committed, synchronized, or published.
</worktree>
