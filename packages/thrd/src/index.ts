#!/usr/bin/env node

import { describeCliFailure, runCli, UsageError } from './cli.js';
import { MarketingClient } from './marketing/adapter.js';
import { ThreadsMCPServer } from './server.js';
import { ThreadsSession } from './session.js';

async function main(args: string[]) {
  if (args[0] === 'marketing') {
    if (args[1] === 'mcp' && args.length === 2) {
      const server = new ThreadsMCPServer(new MarketingClient(process.env));
      await server.run();
      return;
    }
    if (args[1] === 'serve' || args[1] === 'worker') {
      if (args.length === 3 && ['--help', '-h'].includes(args[2])) {
        console.log(
          args[1] === 'serve'
            ? 'Usage: thrd marketing serve. Configure THRD_MARKETING_ORIGIN, THRD_MARKETING_DATA_DIR and THRD_MARKETING_SETUP_TOKEN.'
            : 'Usage: thrd marketing worker [--once]. Configure THRD_MARKETING_DATA_DIR and THRD_MARKETING_WORKER_TOKEN.'
        );
        return;
      }
      const once = args[1] === 'worker' && args.length === 3 && args[2] === '--once';
      if (args.length !== 2 && !once)
        throw new UsageError('Unexpected marketing runtime arguments.');
      const { runMarketingRuntime } = await import('./marketing/runtime.js');
      await runMarketingRuntime(args[1], once);
      return;
    }
  }
  const session = new ThreadsSession(process.env);
  if (args.length > 0) {
    console.log(await runCli(args, session));
    return;
  }

  const client = await session.connect('mcp');
  const server = new ThreadsMCPServer();
  server.setClient(client);
  await server.run();
}

main(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof UsageError) {
    console.error(`${error.message} Run \`thrd --help\`.`);
    process.exitCode = 2;
  } else {
    console.error(describeCliFailure(error));
    process.exitCode = 1;
  }
});
