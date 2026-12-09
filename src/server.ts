import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { ThreadsClient } from './client/threads-client.js';
import { type MarketingClient, marketingOperations } from './marketing/adapter.js';
import { operations } from './operations.js';

export class ThreadsMCPServer {
  private server: Server;
  private client: ThreadsClient | null = null;

  constructor(private readonly marketing?: MarketingClient) {
    this.server = new Server(
      { name: 'threads-mcp', version: '1.0.0' },
      { capabilities: { tools: {} } }
    );
    this.setupHandlers();
  }

  private setupHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: (this.marketing ? marketingOperations : operations).map((operation) => operation.tool),
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (this.marketing) {
        const operation = marketingOperations.find((entry) => entry.tool.name === params.name);
        if (!operation) throw new Error(`Unknown tool: ${params.name}`);
        const output = await this.marketing.execute(operation, params.arguments ?? {});
        return {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
          isError: !output.ok,
        };
      }
      if (!this.client) {
        throw new Error(
          'Threads client not initialized. Please configure access token and user ID.'
        );
      }

      const operation = operations.find((entry) => entry.tool.name === params.name);
      if (!operation) throw new Error(`Unknown tool: ${params.name}`);
      const prepared = operation.prepare(params.arguments ?? {});
      if (!prepared.ok) {
        throw new Error(`Invalid parameters: ${JSON.stringify(prepared.error.errors)}`);
      }
      try {
        const output = await prepared.execute(this.client);
        return { content: [{ type: 'text', text: JSON.stringify(output, null, 2) }] };
      } catch (error) {
        if (error instanceof z.ZodError) {
          throw new Error(`Invalid Threads API response: ${JSON.stringify(error.errors)}`);
        }
        throw error;
      }
    });
  }

  setClient(client: ThreadsClient) {
    this.client = client;
  }

  async run(transport: Transport = new StdioServerTransport()) {
    await this.server.connect(transport);
  }
}
