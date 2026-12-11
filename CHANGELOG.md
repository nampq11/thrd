# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## [1.3.1] - 2026-12-11

### Fixed

- Fixed account insights in `thrd insights` and `threads_get_insights` to handle daily views with timestamps, range totals (including zero), and clicks per link in the same response. (#26, #27)

## [1.3.0] - 2026-12-10

- OAuth settings can live in `~/.thrd/settings.json` instead of environment variables. The CLI and local MCP read `appId`, `appSecret`, the callback host, port, TLS files, `redirectUri` and `tokenPath` from the home directory; a complete `THREADS_APP_ID` and `THREADS_APP_SECRET` pair still selects environment-only OAuth and ignores the file.
- Setting only one of `THREADS_APP_ID` or `THREADS_APP_SECRET` is an error instead of pairing it with the other value from `settings.json`.
- Unknown keys in `settings.json` are ignored so an older `thrd` keeps working with a file written for a newer release, and invalid settings name the expected type.
- `pnpm check:package` verifies the packed file list against the compiler output and runs `thrd --help` from a scratch install of the tarball through `npm exec`.

## [1.2.0] - 2026-12-10

### Added

- **Threads CLI and agent skill** - the `thrd` command with MCP parity and a skill guide for agents.
- **Marketing workspace for Threads** - web review and exact-revision approval, scheduling by IANA time zone, the same drafts through MCP and CLI, a Today dashboard, reply inbox, writing experiments and per-post attribution reports with on-time publishing. Agents get the draft page link (`editUrl`) in MCP and CLI responses, and the Today dashboard warns about Threads connections that need reconnecting or expire within seven days.
- **Plugins for Claude Code and Codex** - a `thrd` plugin that packages the Threads skill for both agents, with marketplace listings.

### Changed

- Renamed the project to thrd and published it to npm as `@nampham1106/thrd`. Existing MCP configurations can continue using `threads-mcp`.

### Fixed

- The OAuth callback runs over HTTPS on a configurable host (`THREADS_OAUTH_HOST`, `THREADS_TLS_CERT`, `THREADS_TLS_KEY`, `THREADS_REDIRECT_URI`, `THREADS_OAUTH_PORT`), so the redirect URI can be registered with Meta and the automatic flow completes.
- Hardened OAuth sessions and npm packaging.
- Thread reads support selected fields and follow the pagination cursor from the `next` link.
- `validateToken` requests the username, so a valid token is no longer rejected.
- `media_type` accepts any string, so posts with `TEXT_POST`, `REPOST_FACADE`, `AUDIO` or newer Meta values no longer fail validation.
- Marketing fixes: drafts affected by profile updates are listed, ambiguous publish rejections are reconciled, attribution visit IDs are canonicalized, and failed syncs and insights reads are reported instead of hidden.

## [1.1.1] - 2025-12-15

### Improved

- **Enhanced OAuth User Experience** - Significantly improved OAuth flow visibility and user guidance:
  - Added prominent visual banners with box-drawing characters for OAuth flow stages
  - Clear step-by-step instructions displayed when browser opens for authorization
  - Token expiration information shown when using existing valid tokens
  - Detailed success messages including token storage location and expiration
  - Better status messages throughout the authentication process
  - More obvious indication when browser will open automatically

## [1.1.0] - 2025-12-15

### Added

- **Automatic OAuth 2.0 Authentication** - Server now handles OAuth flow automatically:
  - Opens browser window for user authorization
  - Exchanges authorization codes for tokens automatically
  - Stores and manages long-lived tokens securely in `.threads-token.json`
  - Automatic token refresh when tokens expire
  - OAuth callback server on port 48810 to avoid collisions
  - `OAuthServer` class for managing the authentication flow
  - `TokenManager` class for secure token storage and refresh
- **Advanced Features**:
  - Rate limiting with token bucket algorithm
  - In-memory caching layer with TTL and LRU eviction
  - Webhook support with HMAC-SHA256 signature verification
  - Event-driven architecture with automatic retries
- **Documentation**:
  - Comprehensive OAuth setup guide (`docs/OAUTH_SETUP.md`)
  - AI-specific documentation (`docs/ai.txt` and `docs/llms.txt`)
  - GitHub Pages website with Threads-themed UI
  - PWA manifest and app icons
  - Favicon and social media cards
  - Changelog page with dark mode support
- **Developer Experience**:
  - Husky pre-commit hooks with lint-staged
  - Commitlint for conventional commits
  - Comprehensive unit tests for OAuth flow (21 tests)
  - Tests for rate limiting, caching, and webhooks
  - `.npmignore` and `.gitignore` configurations

### Changed

- **Breaking**: Configuration now supports OAuth 2.0:
  - Use `THREADS_APP_ID` and `THREADS_APP_SECRET` instead of `THREADS_ACCESS_TOKEN` (recommended)
  - Legacy `THREADS_ACCESS_TOKEN` and `THREADS_USER_ID` still supported as fallback
- `ThreadsClient` now accepts `TokenManager` for dynamic token retrieval
- Package published as `@pegasusheavy/threads-mcp` with public access

### Fixed

- Corrected GitHub repository URLs from `PegasusHeavyIndustries` to `pegasusheavy`
- Fixed TypeScript errors in OAuth server related to unused variables
- Fixed Axios mocking in OAuth tests using `vi.mocked()`

## [1.0.0] - 2025-12-15

### Added

- Initial release of Threads MCP Server
- Complete Threads API v1.0 integration
- MCP protocol implementation with 8 powerful tools:
  - `threads_get_profile` - Get user profile information
  - `threads_get_threads` - List user's threads with pagination
  - `threads_get_thread` - Get specific thread details
  - `threads_create_thread` - Create new threads with text/image/video
  - `threads_get_insights` - Get analytics and metrics
  - `threads_get_replies` - Get replies to threads
  - `threads_get_conversation` - Get full conversation threads
  - `threads_reply_to_thread` - Reply to existing threads
- ThreadsClient class for direct API access
- Type-safe API with Zod schema validation
- Comprehensive error handling with ThreadsAPIError
- Full TypeScript support
- > 90% test coverage with Vitest
- Detailed documentation and examples
- MIT License

### Technical Details

- Built with @modelcontextprotocol/sdk v1.0.4
- Uses axios v1.7.9 for HTTP requests
- Zod v3.24.1 for runtime type validation
- TypeScript 5.7.2
- Node.js 18+ required
- pnpm package manager

### Development

- ESLint configuration for code quality
- Prettier configuration for code formatting
- Vitest for testing with coverage reporting
- GitHub Actions CI/CD ready (to be configured)
- Conventional commits structure

[1.1.1]: https://github.com/pegasusheavy/threads-mcp/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/pegasusheavy/threads-mcp/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/pegasusheavy/threads-mcp/releases/tag/v1.0.0
