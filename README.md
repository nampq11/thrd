# thrd

thrd provides a CLI, a Model Context Protocol (MCP) server, and an agent skill for reading, publishing, and managing content on Meta Threads.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/Node-%3E%3D18.0.0-green.svg)](https://nodejs.org/)
[![Test Coverage](https://img.shields.io/badge/coverage-%3E90%25-brightgreen.svg)](https://vitest.dev/)

🌐 **[Visit the Website](https://pegasusheavyindustries.github.io/threads-mcp/)** for a better reading experience!

## Features

- 🚀 **Complete Threads API Integration** - Full support for Threads.com API v1.0
- 🔧 **MCP Protocol** - Standard Model Context Protocol implementation
- 💻 **CLI and Agent Skill** - Sign in with OAuth and use all Threads tools without starting MCP
- 📊 **Analytics & Insights** - Access engagement metrics and analytics
- 💬 **Conversation Management** - Create threads, replies, and manage conversations
- 🎯 **Type-Safe** - Full TypeScript support with Zod schema validation
- ⚡ **Rate Limiting** - Token bucket algorithm to prevent API rate limit violations
- 💾 **Caching Layer** - In-memory caching with TTL and LRU eviction
- 🔔 **Webhook Support** - Event-based webhooks with automatic retries and signature verification
- ✅ **Well Tested** - >90% test coverage with Vitest
- 🔄 **Modern Stack** - Built with latest npm packages and best practices

## Marketing workspace

Run `thrd marketing serve` to connect a Threads account in the browser, confirm a
product profile, and review and schedule drafts. `thrd marketing mcp` and the
Agent Skill + CLI share the workspace's drafts and permissions.
[Marketing workspace setup](https://github.com/nampq11/thrd/blob/main/docs/MARKETING_WORKSPACE.md)

## Available Tools

The server provides the following MCP tools:

### Profile & Content Management

- **`threads_get_profile`** - Get authenticated user's profile information
- **`threads_get_threads`** - Retrieve user's threads (posts) with pagination
- **`threads_get_thread`** - Get a specific thread by ID
- **`threads_create_thread`** - Create new threads with text, images, or videos
- **`threads_reply_to_thread`** - Reply to existing threads

### Engagement & Analytics

- **`threads_get_insights`** - Get analytics for threads or user account
- **`threads_get_replies`** - Retrieve replies to a specific thread
- **`threads_get_conversation`** - Get full conversation threads

## Prerequisites

Before you begin, you'll need:

1. **Node.js 18+** - [Download here](https://nodejs.org/)
2. **pnpm (source builds only)** - Install with `npm install -g pnpm`
3. **Meta Developer Account** - [Sign up here](https://developers.facebook.com/)
4. **Threads Account** - Your personal Threads account
5. **OAuth 2.0 Credentials** - See [OAuth Setup Guide](docs/OAUTH_SETUP.md)

### Getting Your Threads API Credentials

**⚠️ Important**: Threads uses OAuth 2.0 authentication. You cannot use simple API keys.

#### Quick Setup (Automatic OAuth)

1. **Create a Meta App**
   - Visit [Meta for Developers](https://developers.facebook.com/)
   - Create a new app and add the Threads API product
   - Add OAuth redirect URI: `https://threads-mcp.meta:48810/callback` (Threads requires HTTPS and rejects `localhost`; see the [OAuth Setup Guide](docs/OAUTH_SETUP.md#step-3-configure-https-for-the-redirect-uri))
   - Get your **Threads App ID** and **Threads App Secret**

2. **Configure Claude Desktop**
   - Add to your Claude Desktop config with just your App ID and Secret
   - The server will automatically handle OAuth on first run
   - A browser will open for you to authorize the app
   - Tokens are stored and automatically refreshed!

That's it! No manual OAuth flow needed. 🎉

📖 **For detailed instructions**, see the [OAuth Setup Guide](docs/OAUTH_SETUP.md)

## Installation

### Run with npx

```bash
npx @nampham1106/thrd --help
npx @nampham1106/thrd auth login
npx @nampham1106/thrd profile --json
```

`npx` runs the CLI without a checkout, pnpm, or a global install. Configure
OAuth in [`~/.thrd/settings.json`](docs/OAUTH_SETUP.md#sign-in-from-the-cli) (v1.3.0+)
or through environment variables before signing in; the CLI does not load
`.env` automatically. To put `thrd` on your `PATH` permanently, run
`npm install -g @nampham1106/thrd` instead.

`@nampham1106/thrd` is this fork's npm package. The older `@pegasusheavy/threads-mcp`
package is separate; existing installations of it are not changed.

### From Source

```bash
# Clone the repository
git clone https://github.com/nampq11/threads-mcp.git thrd
cd thrd

# Install dependencies
pnpm install

# Build the project
pnpm run build
```

To try your local build with `npx`, run `pnpm pack` and pass
the resulting archive to `npx`:

```bash
npx --yes ./nampham1106-thrd-1.3.0.tgz --help
```

## Configuration

### Automatic OAuth (Recommended)

The simplest way is to let the server handle OAuth automatically. To run from
a source build instead of npm, use `"command": "node"` with
`"args": ["/absolute/path/to/thrd/dist/index.js"]`.

**For Claude Desktop**, edit your config file:

- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%\Claude\claude_desktop_config.json`
- **Linux**: `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "threads": {
      "command": "npx",
      "args": ["-y", "@nampham1106/thrd"],
      "env": {
        "THREADS_APP_ID": "your-app-id",
        "THREADS_APP_SECRET": "your-app-secret",
        "THREADS_OAUTH_HOST": "threads-mcp.meta",
        "THREADS_TLS_CERT": "/path/to/threads-mcp.meta.pem",
        "THREADS_TLS_KEY": "/path/to/threads-mcp.meta-key.pem"
      }
    }
  }
}
```

When you start Claude Desktop:

1. A browser will automatically open
2. Log in and authorize the app
3. Done! Tokens are stored and auto-refreshed

### Manual Token (Legacy)

If you prefer to use pre-generated tokens:

```json
{
  "mcpServers": {
    "threads": {
      "command": "npx",
      "args": ["-y", "@nampham1106/thrd"],
      "env": {
        "THREADS_ACCESS_TOKEN": "your-long-lived-token",
        "THREADS_USER_ID": "your-user-id"
      }
    }
  }
}
```

See [OAuth Setup Guide](docs/OAUTH_SETUP.md) for manual OAuth flow instructions.

## Usage

### CLI and Agent Skill

After [setting up Meta OAuth and the HTTPS callback](docs/OAUTH_SETUP.md#step-3-configure-https-for-the-redirect-uri), put the account settings in [`~/.thrd/settings.json`](docs/OAUTH_SETUP.md#sign-in-from-the-cli) or set the same OAuth environment variables in your terminal and MCP host:

```bash
thrd auth login
thrd auth status --json
thrd profile --json
thrd posts list --limit 10 --json
thrd posts get 123456789 --json
```

The package provides `thrd` and the compatibility command `threads-mcp`. From a source checkout, use `pnpm dev auth login`. CLI and MCP expose the same Threads operations and accept the same input fields. OAuth login and status are local CLI commands, not MCP tools.

| Operation    | CLI example                                                             |
| ------------ | ----------------------------------------------------------------------- |
| Profile      | `thrd profile --json`                                                   |
| List posts   | `thrd posts list --limit 10 --json`                                     |
| Read post    | `thrd posts get 123456789`                                              |
| Publish post | `thrd posts create --text "Hello Threads"`                              |
| Insights     | `thrd insights --metrics views,likes` (add a post ID for post insights) |
| Replies      | `thrd posts replies 123456789 --reverse`                                |
| Conversation | `thrd posts conversation 123456789`                                     |
| Reply        | `thrd posts reply 123456789 --text "Thanks!"`                           |

Use `thrd profile --fields id --json` to read only the account ID. To page through posts, request an envelope with `data` and `nextCursor`.

```bash
thrd posts list --limit 10 --include-pagination --json
thrd posts list --limit 10 --include-pagination --after '<nextCursor>' --json
```

Pass the returned cursor as `--after`, keep the same `--limit` and `--fields` across pages, and stop when `nextCursor` is `null`. MCP clients use `includePagination: true` and `after` on `threads_get_threads`. With pagination output disabled, both interfaces return the posts array.

Account insights can include daily `values` with `end_time` for views, `total_value`
for range totals such as likes, and `link_total_values` for clicks in the same response.

Publishing and replying write to Threads immediately. To guard against posting from the wrong account, pass its user ID as `--expected-user-id` in the CLI or `expectedUserId` to the MCP write tool. Append `--help` to a command for all flags, or run `thrd skill` for workflows covering reads, confirmed writes, and error recovery.

### Claude Code and Codex plugins

Both marketplaces in the repository root point to the [thrd plugin](plugins/thrd/), which bundles the [Threads skill](skills/threads/). The skill uses your configured Threads MCP tools or the `thrd` CLI on your `PATH`. Set up the [marketing workspace connection](docs/MARKETING_WORKSPACE.md) for drafts, scheduling, and reports, or follow the [OAuth setup guide](docs/OAUTH_SETUP.md) for direct access to a Threads account.

**Claude Code** — Run these commands in a Claude Code session. Replace `/path/to/thrd` with the absolute path to this checkout.

```text
/plugin marketplace add /path/to/thrd
/plugin install thrd@thrd-plugins
/reload-plugins
```

Run `/thrd:threads` or ask Claude for a Threads task. To try a local checkout for one session, start Claude Code with `claude --plugin-dir /path/to/thrd/plugins/thrd`.

**Codex** — Run these commands in a shell. Replace `/path/to/thrd` with the absolute path to this checkout.

```sh
codex plugin marketplace add /path/to/thrd
codex plugin add thrd@thrd-plugins
```

Start a new Codex session and select `thrd:threads` with `/skills` or from the skill picker that opens when you type `$`.

Once the plugin files are on the repository's default branch, you can use `nampq11/thrd` in place of the local path in either marketplace command.

#### Build standalone plugin ZIPs

Run `npm run package:plugins` from the repository root with Node.js and the `zip` command installed. The build writes `thrd-claude-code-v<version>.zip` and `thrd-codex-v<version>.zip` under `dist/plugins/thrd-v<version>/`. Extract the ZIP for your host into a persistent directory and follow its README. [Claude Code instructions](docs/plugin-claude-code.md) · [Codex instructions](docs/plugin-codex.md)

After editing the canonical skill under `skills/threads/`, run `npm run sync:plugin-skill` and include the updated plugin copy in the same change. The ZIP build checks that the full skill tree matches, and CI runs that build for pull requests.

For other agents, copy [`skills/threads/`](skills/threads/) to the agent's skill directory or run `npx skills add nampq11/threads-mcp --skill threads` from the project that should load it.

### Running the Server

```bash
# If installed globally
threads-mcp

# If running from source
pnpm run dev
```

### Using with MCP Clients

Configure your MCP client (like Claude Desktop) to use this server:

```json
{
  "mcpServers": {
    "threads": {
      "command": "threads-mcp",
      "env": {
        "THREADS_ACCESS_TOKEN": "your-access-token",
        "THREADS_USER_ID": "your-user-id"
      }
    }
  }
}
```

### Example Tool Calls

#### Get Your Profile

```json
{
  "name": "threads_get_profile",
  "arguments": {}
}
```

#### Create a Thread

```json
{
  "name": "threads_create_thread",
  "arguments": {
    "text": "Hello from the Threads MCP Server! 🚀",
    "replyControl": "everyone"
  }
}
```

#### Get Thread Insights

```json
{
  "name": "threads_get_insights",
  "arguments": {
    "threadId": "thread-id-here",
    "metrics": ["views", "likes", "replies", "reposts"]
  }
}
```

#### Reply to a Thread

```json
{
  "name": "threads_reply_to_thread",
  "arguments": {
    "threadId": "thread-id-to-reply-to",
    "text": "Great post!",
    "replyControl": "accounts_you_follow"
  }
}
```

## Development

### Project Structure

```
thrd/
├── src/
│   ├── client/           # Threads API client
│   │   ├── __tests__/    # Client tests
│   │   └── threads-client.ts
│   ├── server/           # MCP server implementation
│   │   ├── __tests__/    # Server tests
│   │   └── server.ts
│   ├── types/            # TypeScript types & Zod schemas
│   │   ├── __tests__/    # Type tests
│   │   └── threads.ts
│   └── index.ts          # Entry point
├── dist/                 # Compiled output
├── coverage/             # Test coverage reports
└── tests/                # Integration tests
```

### Available Scripts

```bash
# Development
pnpm run dev              # Run in development mode with tsx
pnpm run build            # Compile TypeScript to JavaScript

# Testing
pnpm test                 # Run tests once
pnpm test:watch          # Run tests in watch mode
pnpm test:coverage       # Generate coverage report

# Code Quality
pnpm run lint            # Lint code with ESLint
pnpm run format          # Format code with Prettier
```

### Running Tests

The project has comprehensive test coverage (>90%):

```bash
# Run all tests
pnpm test

# Run with coverage
pnpm test:coverage

# Watch mode for development
pnpm test:watch
```

### Code Quality

```bash
# Lint your code
pnpm run lint

# Format code
pnpm run format
```

## API Reference

### ThreadsClient

The core client for interacting with the Threads API.

#### Constructor

```typescript
const client = new ThreadsClient({
  accessToken: string;
  userId: string;
  apiVersion?: string; // Optional, defaults to 'v1.0'
});
```

#### Methods

- `getProfile()` returns a `ThreadsUser`. Pass field names to get a `SelectedThreadsUser`.
- `getThreads(params?)` returns a posts array. `getThreadsPage(params?)` returns `data` and `nextCursor`. Both accept `limit`, `fields`, and `after`.
- `getThread(threadId)` returns a `ThreadsMedia`. Pass field names as the second argument to get a `SelectedThreadsMedia`.
- `createThread(params: CreateThreadParams): Promise<CreateThreadResponse>`
- `getThreadInsights(threadId: string, params: GetInsightsParams): Promise<ThreadsInsights[]>`
- `getUserInsights(params: GetInsightsParams): Promise<ThreadsAccountInsights[]>`
- `getReplies(threadId: string, params?: GetRepliesParams): Promise<ThreadsReplies>`
- `getConversation(threadId: string, params?: GetRepliesParams): Promise<ThreadsConversation>`
- `replyToThread(threadId: string, text: string, replyControl?: string): Promise<CreateThreadResponse>`
- `validateToken(): Promise<boolean>`

## Error Handling

The client includes comprehensive error handling:

```typescript
import { ThreadsAPIError } from 'threads-mcp';

try {
  await client.createThread({ text: 'Hello!' });
} catch (error) {
  if (error instanceof ThreadsAPIError) {
    console.error('API Error:', error.message);
    console.error('Status Code:', error.statusCode);
    console.error('Response:', error.response);
  }
}
```

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'feat: add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

### Development Guidelines

- Write tests for new features (maintain >90% coverage)
- Follow the existing code style
- Update documentation as needed
- Use conventional commits (enforced by Git hooks)

### Git Hooks

This project uses Husky to enforce code quality:

- **pre-commit**: Runs linting, formatting, and type checking
- **pre-push**: Runs full test suite, coverage check, and build verification
- **commit-msg**: Validates commit message format (conventional commits)

See [docs/GIT_HOOKS.md](docs/GIT_HOOKS.md) for detailed information about Git hooks.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

Copyright (c) 2025 Pegasus Heavy Industries LLC

## Support

- [Marketing workspace contract and fixtures](https://github.com/nampq11/thrd/blob/main/docs/MARKETING_CONTRACT.md)
- 📚 [Threads API Documentation](https://developers.facebook.com/docs/threads)
- 🐛 [Report Issues](https://github.com/nampq11/threads-mcp/issues)
- 💬 [MCP Protocol Documentation](https://modelcontextprotocol.io/)

## Acknowledgments

- Built with [MCP SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- Powered by [Threads API](https://developers.facebook.com/docs/threads)
- Type validation with [Zod](https://github.com/colinhacks/zod)
- Testing with [Vitest](https://vitest.dev/)

---

Made with ❤️ by Pegasus Heavy Industries LLC
