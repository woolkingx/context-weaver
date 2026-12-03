#!/usr/bin/env node

import './runtime-warning-policy.mjs';

process.stdout.on('error', () => {
  process.exitCode = 1;
});

try {
  const { CliApplication } = await import('./cli-application.mjs');
  const args = process.argv.slice(2);
  let text;
  if (args[0] === '--rpc2') {
    if (args.length !== 1) throw new Error('--rpc2 accepts one stdin document and no command arguments.');
    process.stdin.setEncoding('utf8');
    text = '';
    for await (const chunk of process.stdin) text += chunk;
  }
  const app = new CliApplication({
    stdout: process.stdout,
    stderr: process.stderr,
    runtimePorts: {
      cwd: () => process.cwd(),
      env: process.env,
      home: process.env.HOME,
    },
  });
  await app.run({ args, text });
  process.exitCode ??= 0;
} catch {
  process.exitCode = 1;
  process.stderr.write('ctx: RPC2 input, output or startup failed. Check the invocation and stream availability.\n');
}
