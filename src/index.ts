#!/usr/bin/env node

import { runCli, UsageError } from './cli.js';
import { ThreadsAPIError } from './client/threads-client.js';
import { ThreadsMCPServer } from './server.js';
import { ThreadsSession } from './session.js';

async function main(args: string[]) {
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
    console.error(`${error.message} Run \`threads-mcp --help\`.`);
    process.exitCode = 2;
  } else {
    const message =
      error instanceof ThreadsAPIError && error.statusCode
        ? `Threads API request failed (HTTP ${error.statusCode}).`
        : error instanceof Error
          ? error.message
          : 'Unexpected Threads error.';
    console.error(message);
    process.exitCode = 1;
  }
});
