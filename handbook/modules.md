---
tags: [handbook, architecture, modules]
description: "What each semantic service and control entry owns, what it excludes, what it exposes, and how they are wired together."
version: 16
---

# Modules

## What

Context Weaver has four semantic source modules. Each admits its source through `FileOwner` and builds complete file-level FileBlock JSONB. The persistent cache accelerates Codebase only; the other three are rebuilt for each request in memory. The cache is not a fifth semantic owner.

```text
Rule ───────┐
Skill ──────┤
Handbook ───┼─> FileOwner -> FileBlock JSONB -> SQL projections -> Tools API
Codebase ───┘                    └─ complete AST value for source files
```

Runtime schema, CLI, the tools catalog, plans, dirtree, SQL, and cache are support responsibilities or projections. They do not create semantic owner rows.

## Source locations

Owner has adopted the src domain layout. Product MJS and runtime JSON contracts live under `src/` in one package. Each semantic domain keeps its service, producer and owned schemas together: `src/codebase/`, `src/rule/`, `src/skill/` and `src/handbook/`. Codebase language frontends live at `src/codebase/parsers/`, FileBlock producers at `src/codebase/producers/`, and existing SQL graph views at `src/codebase/graph/`; those views are not an independent graph owner.

`src/data/` holds the Unified Data Service composition and its `file/`, `store/`, `projection/`, `sql/` and `cache/` capabilities. `src/cli/` owns the sole executable and message integration (`CliArgvParser`, `CliApplication`, `CliRuntime`); `src/api/` holds the sole tools schema and its existing consumer. `src/worktree/`, `src/config/`, `src/schema/`, `src/errors/` and `src/audit/` retain their existing support responsibilities. Configured skill path interpretation belongs at `src/config/skill-paths.mjs`, so line reads do not depend on a peer semantic service.

These locations change physical organization only. They do not introduce a domain framework, a new semantic owner, another catalog, old-path re-export aliases, or a change to RPC2, FileBlock/SQL and session lifecycle. The root `ctx.mjs` remains a thin launcher of `src/cli/context-weaver.mjs`; package bin points to that same executable. `handbook/`, `docs/`, `.claude/skills/`, `test/` and `scripts/` remain at the package root. The document tree `handbook/` and product code `src/handbook/` have different owners and purposes.

## Rule

**Owns** project and global `AGENTS.md` constraints.

**Excludes** skill procedures and handbook meaning. A rule states a binding constraint, invariant, permission, or prohibition; it does not describe a repeatable procedure and does not own architecture reasoning.

**Exposes** `src/rule/rule-service.mjs`. The public method is `read`, which returns a `RuleResult` block carrying the rule rows and the cache provenance; it delegates to `queryRules`, which asks the Unified Data Service for the projection rather than reading storage itself.

**Admission** uses the same `FileOwner` path as every other owner. Rule may name additional global roots, each admitted separately.

## Skill

**Owns** project and configured global `SKILL.md` procedures.

**Excludes** constraints and product truth. A skill owns reusable how and when; it may not override a governing rule or silently decide product truth.

**Exposes** `src/skill/skill-service.mjs` with three operations over `.claude/skills/<name>/SKILL.md`: `search` ranks by keyword and lists the skill directory tree, `read` returns the `SKILL.md` body with references and sub-skills as headers — named `into` items load in full — and `list` returns the skill directory tree. Search returns `SkillReport`, read returns `SkillLoad`, and list returns `SkillList`, produced by `src/skill/skill-implementation.mjs`, and each call runs inside a projection session scoped to the `skills` owner.

**Relation** Skill follows the agent route in [[handbook/routing]]: the handbook route selects which skill is primary, and the selected skill owns the procedure.

## Handbook

**Owns** product and architecture truth: purpose, object meanings, owner boundaries, legal relations, lifecycle, operations, proof, and evolution. It is the notes in this directory, indexed by `handbook/README.md`.

**Excludes** reusable how. Procedures live in skills and references; execution order lives in plans; evidence lives in verification records. The handbook states what is true and who owns it, not how to perform a task.

**Exposes** `src/handbook/handbook-service.mjs` with the single method `read`, which is currently in maintenance status for public CLI queries while notes are read directly. Ingestion into document cache is active through `HandbookStore` (`src/handbook/unit-block-store.mjs`), which parses dual-format (`ob` Markdown and `xml` unit blocks) into `handbook_block` JSONB FileBlocks. Under ADR-008 and ADR-009, handbook blocks are retained in doc-cache for full-text search and are detached from persistent relational SQL tables (`node_rows`, `edge_rows`).

**Status** direct Markdown readback is the canonical truth. Document cache ingestion is verified across all handbook notes, while public `ctx handbook` CLI routing remains a maintenance endpoint. See [[handbook/README]] and ADR-009 in [[handbook/decisions]].

## Codebase

**Owns** admitted implementation files, parser evidence, and complete ASTs. It owns the official language frontend and the AST-to-JSONB evidence contract.

**Excludes** the other three owners' content. It does not interpret rules, load skills, or restate handbook meaning.

**Exposes** nine methods through `src/codebase/codebase-service.mjs`: `searchText`, `readLines`, `getStructure`, `findCallers`, `findCallees`, `getDependencies`, `getDependents`, `getDataFlow`, `findCallPath`. Text search filters admitted FileBlocks; line reads retain ContentSliceSensor. Graph methods use canonical node/edge SQL projections and the exact, bounded semantics in [[handbook/api]]. No graph owner, ranking replacement, global find/grep/eval or compatibility aliases are introduced.

## Unified Data Service

**Owns** the three shared data capabilities: `file` admission and FileBlock publication, `sql` read-only projection, and `cache` freshness and lifecycle. It is the integration point for FileBlock loading, SQL, cache lifecycle, and Handbook data projection.

**Exposes** `src/data/unified-data-service.mjs`, which composes `ToolsApi` and coordinates projection sessions; `src/data/sql/sql-service.mjs`, whose `query` returns a `SqlResult`; and `src/data/cache/cache-service.mjs`, whose `getStatus`, `refresh`, `clear`, and `gc` return `CacheStatus`, `CacheBuild`, `CacheClear`, and `CacheGc`.

**Excludes** semantic meaning. `file` is an internal data capability and is not a public CLI target.

**Relation** the four semantic services request these capabilities through the Unified Data Service and, for Codebase, the shared persistent FileBlock storage. They do not own those lifecycles, and no service may bypass the Unified Data Service to keep a second persisted semantic state.

## CLI

**Owns** argv/stdin RPC2 message admission and direct domain-class invocation in the existing CliApplication, plus full JSON response transport at the canonical entry. The sole tools.schema defines identity/params; schema2object owns checks/defaults. CliRuntime keeps one call's Worktree/config/audit/timer state and throws failures without printing a legacy error or exiting the process. Each batch item gets fresh state, with no per-item process listener. No generic executor, adapter hierarchy or new runtime owner is added. See [[handbook/api]]; MCP remains separate.

**Excludes** business logic, domain result shaping, FileBlock mutation, and any second command catalog.

**Located at** `src/cli/`, with `help-text.mjs` rendering the seven-entry catalog and the handbook-defined routing contract.

## Worktree call context

**Owns** `src/worktree/worktree.mjs` defines the Worktree domain class. One instance retains the invocation cwd and its discovered worktree context for one call. It owns enclosing normal/linked worktree detection, registered or immediate-child worktree discovery, candidate selection results, and root resolution. Runtime composes it as `call.worktree`; `call.worktree.cwd` supplies root defaults after a single context is known. `src/worktree/normalize-root.mjs` only normalizes the selected path and checks generic project-container safety; it does not select master.

**Exposes internally** `detect({})` returns a single `Worktree` result or a `WorktreeList`; `resolveRoot({root, hintPath})` / `resolveInvocation({root, payload})` applies a nonempty explicit root (falling back to `dirname` if given a file), uses the detected call `cwd`, or infers the enclosing worktree from target paths when invoked from a container directory, returning `rootNote` for result provenance. A list carries scope, candidate cwd values and next-step guidance, and the CLI returns it before source admission, owner invocation or cache mutation. Multiple candidates never pick a worktree by name. An empty bare candidate set also preserves selection state instead of pretending the bare repository is a working copy.

**Excludes** FileOwner admission, semantic production, cache/database lifecycle, Git mutation and release policy. Worktree is support domain state, not a fifth semantic source or an eighth public API target. Actual discovery errors remain structured with safe context and recovery guidance, following [[handbook/api]] and [[handbook/contract]].

## Storage and integration

`file_blocks` holds Codebase FileBlocks when persistent cache acceleration is enabled, while `:memory:` SQLite remains sufficient for DB-less or local-trace Codebase execution as well as Handbook, Rule, and Skill requests (ADR-008, ADR-012). Its value is JSONB and may contain source-addressable frontend evidence. `nodes`, `edges`, and `file_ast` are read-only SQL projections, never normalized storage. `token_weight` is retired (ADR-011); legacy table bytes remain inaccessible to public SQL. Cache manifests and releases contain lifecycle metadata only.

The persistent cache is one SQLite database per normalized root at `<paths.cacheDir>/<root-hash>/cache.db` (default `~/.ctx/cache`), resolved by `RootStore`, so each worktree or cwd is an independent unit (see ADR-007 in [[handbook/decisions]]). `FileBlockStore` owns the connection and its close lifecycle and composes the schema, FileBlock, `files` ledger, owner manifest, and publication targets; each consumer is given only the target it uses.

The four semantic owners (rules, skills, handbook, codebase) are cleanly declared in `src/data/persistent-owners.mjs` through `PERSISTENT_OWNER_DEFINITIONS`, each connecting directly to its single-responsibility producer (`rule-producer.mjs`, `skill-producer.mjs`, `handbook-producer.mjs`, `codebase-loader.mjs`) without intermediate wrapper classes. They collaborate by composition, none extends another, and all public/internal calls follow `target.method(payload)`. Today Rule and Skill FileBlocks are published to the per-root cache while Handbook is ingested into doc-cache and detached from SQL graph tables (ADR-008, ADR-009, ADR-010).

## Related

[[handbook/architecture]], [[handbook/flow]], [[handbook/contract]]
