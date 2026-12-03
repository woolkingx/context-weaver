---
tags: [handbook, contract, cli]
description: "The observable public contract of the seven CLI entries, the target.method(payload) call shape, admission rules, boundaries, and error behavior."
version: 12
---

# Contract

## What

The canonical `src/api/tools.schema.json` is now a Draft-07 JSON Schema of JSON-RPC 2.0 API requests, success/error responses and non-empty batches. `definitions.ApiRequest.oneOf` references the 19 sole method definitions; each defines an exact `target.method` identity and its named `params` payload, sharing the generic Request envelope. Metadata and payload constraints remain owned by that same definition. See [[handbook/api]] for the wire contract.

The owner has authorized direct domain-class execution of RPC2 messages after the schema/consumer phase. tools.schema.mjs derives the catalog, payload factories and tool graph from the original ApiRequest refs, with schema2object checking combinators internally. No expansion API, normalized schema, second catalog, executor framework or compatibility layer is introduced. CLI stdout now carries RPC2 responses; the 19 methods and domain results retain their meaning. See [[handbook/api]] for the accepted execution profile; MCP remains separate and runtime acceptance requires independent evidence.

The seven first-level entries carry 19 methods in total. The method name is the schema identity; the usage string is its projection on the command line.

| Target | Kind | Methods | Usage |
| --- | --- | --- | --- |
| `help` | CLI control entry | `render` | `ctx help [--full]` |
| `sql` | Unified Data Service | `query` | `ctx sql "<SELECT ...>" [--owners <list>]` |
| `cache` | Unified Data Service | `getStatus`, `refresh`, `clear` | `ctx cache <getStatus\|refresh\|clear> [owners]` |
| `rule` | Semantic service | `read` | `ctx rule [--root <path>]` |
| `skill` | Semantic service | `search`, `read`, `list` | `ctx skill search [term]`, `ctx skill read <name> [into...]`, `ctx skill list` |
| `handbook` | Semantic service | `read` (disabled; reports a maintenance status) | `ctx handbook [--chapter <name>\|--tags <list>\|--ids <list>]` |
| `codebase` | Semantic service | `searchText`, `readLines`, `getStructure`, `findCallers`, `findCallees`, `getDependencies`, `getDependents`, `getDataFlow`, `findCallPath` | `ctx codebase <method> ...` — exact payload and behavior in [[handbook/api]] and canonical schema |

Each method definition carries description/help/usage/output metadata and an allOf specialization whose params attributes carry descriptions and argv metadata. `file` is an internal data capability of the Unified Data Service, not a public target.

`ctx handbook` is currently unavailable against the notes in this directory because the runtime handbook module is disabled and its rewrite is withdrawn by ADR-008 in [[handbook/decisions]]; see the known gap in [[handbook/README]]. The contract for that target is stated here as the accepted target state, not as current verified behavior.

## Call contract

The semantic form remains target.method(payload); its wire form is JSON-RPC 2.0. CliApplication directly validates the message and invokes the existing domain class method with its named params. The canonical executable accepts argv or one stdin JSON document with --rpc2; both return RPC2 envelopes, with no legacy output/exit compatibility path. The detailed execution/error/batch profile is owned by [[handbook/api]].

The CLI is a thin projection of calls into stateful semantic Class Instances or named stateless APIs. Every command is a Call with the uniform shape `target.method(payload)`.

Each call has a Worktree domain instance at `call.worktree`. Root defaults to its detected `cwd`, including calls made from a worktree subdirectory. An absent or valueless `--root` uses that default; an explicit value selects a root relative to the original invocation cwd. When discovery yields multiple worktrees, the CLI returns a `WorktreeList` with candidates and a selection route before invoking any command owner. This is a successful context-selection result, not an error or permission to choose master. Actual discovery failures preserve the scope, stable code and recovery direction. See [[handbook/api]] and [[handbook/modules]].

`tools.schema` admits and validates the input payload. The target is injected and allowlisted. Ports are injected. A call produces a bounded Result Object or evidence value and does not require an output-schema gate; output remains projection data and is not rejected merely for shape.

If one result is passed to another API, it becomes that receiving API's input and is validated only at the receiving boundary. No command invents a private schema or performs arbitrary method dispatch. `tools.schema.json` alone owns required/default/minimum/enum and argv metadata. CliApplication admits the generic envelope, exact method and original params/defaults before Worktree selection; a selected-root call then invokes the domain owner directly. A valid selection result stops before owner invocation. Config `modules.<name>: false` returns method-unavailable -32601 with MODULE_DISABLED and recovery guidance, without loading the owner. The switch defaults to on. Protocol/domain failures are RPC error envelopes rather than OS exit codes; maintenance ModuleStatus remains a success value.

Cross-module information is obtained by the caller through separate module calls. Each result stays scoped to its module, and the caller interprets the results. The CLI does not merge sibling service results, and there is no global composition command, composition service, or merged CLI layer.

Multi-method targets require an explicit schema method; unknown or omitted methods return -32601, including flag-bearing calls. Invalid method params return -32602. No old aliases remain. Single-method targets retain their short forms. Symbol ambiguity, exact endpoint matching, bounded call paths, partial data-flow evidence and retired SQL capability are governed by [[handbook/api]].

## Admission contract

`FileOwner` is the only cwd-local filesystem admission owner. It applies global safety exclusions before repository policy.

In a Git repository it uses Git standard exclusions, including the worktree pointer, `.gitignore`, `info/exclude`, and configured global excludes. In an explicitly non-Git root it reads nested `.gitignore` files plus a root `info/exclude` when present, and global safety exclusions still win. If Git is needed but unavailable, the owner result is unavailable, names `GIT_UNAVAILABLE`, and tells the caller to install Git or to use an explicitly non-Git root. A projection must preserve that state rather than collapsing it to missing.

`FilteredFilesystem` is `FileOwner`'s safety primitive, not a content owner. No owner may read around `FileOwner` or persist projected objects and relations as a second source.

What is admitted is then queryable. The `sql` submodule queries published FileBlocks by `id`, by `tags`, and by relation, and derives every object, relation, selection, diagnostic, and named view from those revisions. The `cache` submodule owns FileBlock freshness and lifecycle. Those three submodules are the whole of the Unified Data Service's responsibility.

OwnerInput is complete only when an added, removed, edited, newly excluded, or newly admitted file changes it. Every semantic owner computes one SHA-256 content hash per admitted source file and uses the path-plus-hash set as its file input, so an edit with unchanged mtime cannot reuse stale content. Rule and Skill owners may name additional global roots, each separately admitted through `FileOwner`. The tools target is the explicit exception: it admits the canonical `tools.schema` source rather than target-repository files.

## Boundary contract

Three rules define the CLI boundaries.

1. CLI owns argument parsing, validation, and routing only.
2. Each semantic module owns its business logic and its internal state.
3. No semantic module may import a peer module or own a data lifecycle.

The Unified Data Service owns the `file`, `sql`, and `cache` submodules: file admission and FileBlock publication, SQL projection, and cache freshness and lifecycle. Semantic modules request those capabilities through the Unified Data Service and shared FileBlock storage. The CLI must not mutate FileBlocks; it may only request changes through module methods.

`node_rows` and `edge_rows` are permitted only as non-canonical, fully derived acceleration tables rebuilt atomically from `file_blocks`. They never become semantic input, and there is no graph module, graph schema, `OwnerSnapshot`, or independently writable graph owner.

## Cache contract

`ctx cache getStatus` asks the same coordinator predicate that load uses; it does not infer freshness from table existence. `ctx cache refresh` ensures the selected owners have current FileBlock revision sets; a true forced rebuild is a separate operation. Normal owner-backed commands automatically revalidate admitted inputs, reuse matching FileBlocks immediately, or rebuild changed files and publish atomically before querying.

The cache contract applies to Codebase as an optional, on-demand incremental accelerator under ADR-008 and ADR-012 in [[handbook/decisions]]. DB-less (`:memory:`) and hierarchical local-loading execution remain valid without requiring a prebuilt `cache.db`. While the Rule, Skill, and Handbook owners still pass through the same cache surface in transitional paths, `ctx cache` continues to report them; a document owner has no required cache state.

Cache provenance is part of the runtime receipt — `fresh`, `rebuilt`, `fallback`, or `unavailable` — and must not be hidden behind a generic success state. See [[handbook/flow]] for the full lifecycle and [[handbook/evidence]] for what proves these behaviors.

## Acceptance meaning

Acceptance is judged against public target.method input/output through the real executable, including the defined RPC2 envelope, ID, error, notification and batch behavior. Internal command state, private properties, call order, cache decisions, optional presentation and debug details are not test points. Both argv and --rpc2 stdin are public invocation surfaces; tests do not import the private dispatcher. Documentation/schema readback and development diagnostics remain separate from fixed-commit product acceptance.

The procedure, the current lane, and the assertion policy are owned by `.claude/skills/test-system/SKILL.md`. This section states what counts as acceptance, not how to run it.

## Source semantics retained

### `ctx.admission`

FileOwner applies global safety exclusions before repository policy. In a Git repository it uses Git standard exclusions including worktree pointer, `.gitignore`, info/exclude, and configured global excludes. In an explicitly non-Git root it reads nested `.gitignore` files plus root info/exclude when present; global safety exclusions still win. If Git is needed but unavailable, the owner result is unavailable, names `GIT_UNAVAILABLE`, and tells the caller to install Git or use an explicitly non-Git root. A projection must preserve that state rather than collapsing it to missing.

### `ctx.boundaries`

CLI boundaries are defined by three rules: (1) CLI owns message/argument admission, direct routing and RPC2 transport; (2) semantic modules own business logic and state; (3) no semantic module imports a peer or owns a data lifecycle. The Unified Data Service owns file admission/publication, SQL and cache. Permanent tests exercise public target.method input/output, including RPC2 envelopes, through the executable; private state/call order/cache decisions/debug details are not acceptance points.

### `ctx.call`

CLI is a thin projection of calls into stateful semantic Class Instances or named stateless APIs. Each command is a Call with the uniform shape `target.method(payload)`. Tools Schema admits and validates the input payload; the target is injected and allowlisted; ports are injected; and Handbook route readback is scoped to the command's declared module or unified service route. A call produces a bounded Result Object or evidence value without requiring an output-schema gate; output remains projection data and is not rejected merely for shape. If one result is passed to another API, it becomes that receiving API's input and is validated only at the receiving boundary. No command invents private Schema or performs arbitrary dynamic method dispatch. A call fails with an Error Object if input validation fails. Cross-module information is obtained by the caller through four separate module calls; each result remains scoped to its module and is interpreted by the caller.

### `ctx.cli`

The seven targets and 19 API identities remain unchanged. The sole schema supplies named params and metadata; the CLI directly routes RPC2 messages to existing domain classes without a second catalog or execution abstraction. The executable accepts argv or --rpc2 stdin and emits RPC2 responses; business meaning remains with the domain owner.

### `ctx.route`

CliApplication uses the original tools.schema consumer to admit envelope, exact method and named params/defaults, then resolves Worktree and directly invokes the domain class. Descriptions/help/usage/argv remain projections of that same method definition. No tools.cli, apiRef, second catalog or generic executor exists. Unavailable methods return -32601; process status follows the operational profile in [[handbook/api]], rather than encoding domain failure.

### `ctx.input`

OwnerInput is complete only when an added, removed, edited, newly excluded, or newly admitted file changes it. Every semantic owner computes one SHA-256 content hash for each admitted source file and uses the path-plus-hash set as its file input; an edit with unchanged mtime therefore cannot reuse stale content. A matching hash returns that file's complete JSONB FileBlock without reparsing or rewriting derived SQL projections. Rules and skills may name additional global roots, each separately admitted through FileOwner. The tools target is the explicit exception: it admits the canonical `tools.schema` source rather than target-repository files. No owner may read around FileOwner or persist projected objects and relations as a second source.

### `ctx.status`

ctx cache getStatus asks the same cache coordinator predicate used by load; it does not infer freshness from table existence. ctx cache refresh ensures selected owners have current FileBlock revision sets; a true forced rebuild is a separate operation. Normal owner-backed commands automatically revalidate admitted inputs, reuse matching FileBlocks immediately, or rebuild changed files and atomically publish before querying. Cache provenance is part of the runtime receipt (fresh, rebuilt, fallback, or unavailable) and must not be hidden behind a generic success state.

### `operations-call`

CLI is a thin projection of calls into stateful semantic Class Instances or named stateless APIs. Each command is a Call with the uniform shape `target.method(payload)`. Tools Schema admits and validates the input payload; the target is injected and allowlisted; ports are injected; and Handbook route readback is scoped to the command's declared module or unified service route. A call produces a bounded Result Object or evidence value without requiring an output-schema gate; output remains projection data and is not rejected merely for shape. If one result is passed to another API, it becomes that receiving API's input and is validated only at the receiving boundary. No command invents private Schema or performs arbitrary dynamic method dispatch. A call fails with an Error Object if input validation fails. Cross-module information is obtained by the caller through four separate module calls; each result remains scoped to its module and is interpreted by the caller.

## Related

[[handbook/definition]], [[handbook/modules]], [[handbook/evidence]]
