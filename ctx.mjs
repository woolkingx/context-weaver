// Keep the documented root entry on the same canonical runtime wiring as the
// package bin. There is one CLI construction owner: src/cli/context-weaver.mjs.
await import('./src/cli/context-weaver.mjs');
