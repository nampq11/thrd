# OAuth 2.0 Setup Guide for Threads MCP Server

This guide walks you through setting up OAuth 2.0 authentication for the Threads API. The Threads MCP Server now handles the entire OAuth flow automatically!

## Table of Contents

- [Quick Start (Recommended)](#quick-start-recommended)
- [Sign in from the CLI](#sign-in-from-the-cli)
- [Token Management](#token-management)
- [Troubleshooting](#troubleshooting)

## Quick Start (Recommended)

The easiest way to use Threads MCP Server is to let it handle OAuth automatically.

### Step 1: Create a Meta App

1. Visit [Meta for Developers](https://developers.facebook.com/)
2. Click **"My Apps"** → **"Create App"**
3. Select **"Other"** as the use case
4. Choose **"Consumer"** as the app type
5. Fill in your app details and click **"Create App"**

### Step 2: Add Threads API

1. In your app dashboard, click **"Add Products"**
2. Find **"Threads"** and click **"Set Up"**

### Step 3: Configure HTTPS for the Redirect URI

Threads only accepts **HTTPS** redirect URIs and rejects `localhost`, so the callback server needs a local hostname and a certificate.

1. Map the hostname to loopback in `/etc/hosts`:

   ```
   127.0.0.1   threads-mcp.meta
   ```

2. Create a self-signed certificate for it (keep the key out of version control):

   ```bash
   openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 \
     -keyout threads-mcp.meta-key.pem -out threads-mcp.meta.pem \
     -subj "/CN=threads-mcp.meta" -addext "subjectAltName=DNS:threads-mcp.meta"
   ```

3. Point the server at it through environment variables (see the snippets below):

   ```
   THREADS_OAUTH_HOST=threads-mcp.meta
   THREADS_TLS_CERT=/path/to/threads-mcp.meta.pem
   THREADS_TLS_KEY=/path/to/threads-mcp.meta-key.pem
   ```

4. Go to **Use cases** → **Threads** → **Settings** → **Client OAuth Settings** in your app dashboard
5. Under **valid OAuth redirect URIs**, add:
   ```
   https://threads-mcp.meta:48810/callback
   ```
   **Click the dropdown suggestion** so the value gets a grey highlight before saving; otherwise the dashboard silently drops it.
6. Click **Save**

⚠️ **Important**: The port must be **48810** unless `THREADS_OAUTH_PORT` is set, and your browser must trust the certificate (add it to the browser's trust store, or click through the warning once).

### Step 4: Get Your App Credentials

1. Go to **Use cases** → **Threads** → **Settings**
2. Note your:
   - **Threads App ID** - Your `THREADS_APP_ID`
   - **Threads App Secret** - Your `THREADS_APP_SECRET`

   Use the Threads pair, not the regular **App ID** / **App Secret** under **Settings** → **Basic**: Meta issues both per app and only the Threads pair works with `graph.threads.net`.

⚠️ **Security Warning**: Never commit your App Secret to version control!

### Step 5: Configure Claude Desktop

Edit your Claude Desktop configuration file:

**macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
**Windows**: `%APPDATA%\Claude\claude_desktop_config.json`
**Linux**: `~/.config/Claude/claude_desktop_config.json`

Add this configuration:

```json
{
  "mcpServers": {
    "threads": {
      "command": "npx",
      "args": ["-y", "@pegasusheavy/threads-mcp"],
      "env": {
        "THREADS_APP_ID": "your-app-id-here",
        "THREADS_APP_SECRET": "your-app-secret-here",
        "THREADS_OAUTH_HOST": "threads-mcp.meta",
        "THREADS_TLS_CERT": "/path/to/threads-mcp.meta.pem",
        "THREADS_TLS_KEY": "/path/to/threads-mcp.meta-key.pem"
      }
    }
  }
}
```

### Step 6: Start Claude Desktop

1. Restart Claude Desktop
2. A browser window will automatically open
3. Log in with your Threads account
4. Click **"Allow"** to authorize the app
5. You'll see a success page - you can close it
6. Claude Desktop is now connected! 🎉

**That's it!** The server will:

- Automatically handle the OAuth flow
- Store your tokens securely
- Refresh tokens automatically before expiry
- Reuse existing tokens on future starts

## Sign in from the CLI

Complete steps 1–4 above. In your own terminal, set `THREADS_APP_ID`, `THREADS_APP_SECRET` and the HTTPS callback settings. With a build that supports the CLI:

```bash
threads-mcp auth login
threads-mcp auth status --json
threads-mcp profile --json
```

With a source checkout, use `pnpm dev auth login`. The command opens the browser and processes the callback automatically; do not copy authorization codes to an agent. CLI commands never open a browser except for `auth login`. If your session has expired or been revoked, sign in again.

### Using Tokens Manually

If you already have a token, use `THREADS_ACCESS_TOKEN` and `THREADS_USER_ID` instead of the app credentials. Set them in your terminal for CLI use, or in your MCP host:

```json
{
  "mcpServers": {
    "threads": {
      "command": "npx",
      "args": ["-y", "@pegasusheavy/threads-mcp"],
      "env": {
        "THREADS_ACCESS_TOKEN": "your-long-lived-token",
        "THREADS_USER_ID": "your-user-id"
      }
    }
  }
}
```

## Token Management

### Token Lifespan

- **Short-lived tokens**: Valid for 1 hour (automatically handled)
- **Long-lived tokens**: Valid for 60 days
- **Automatic refresh**: Tokens are refreshed 7 days before expiry

### Token Storage

Both modes use `~/.threads-mcp/app-<app-id>/.threads-token.json` by default. Set `THREADS_TOKEN_PATH` to the same absolute file path in both environments to override it. Older project-local tokens aren't reused; run `auth login` once to populate the new store. Keep token files out of version control.

If the token path contains invalid or older-format data, login fails without replacing it. Move the file aside or choose a different `THREADS_TOKEN_PATH` before signing in.

Use a separate path for each account or Meta app. CLI and MCP pick up a replacement token for the same account on their next request. Restart MCP if you sign in to a different account on the same path; the running server refuses to switch accounts.

### Automatic Token Refresh

When an API request needs a token within 7 days of expiring, either mode automatically refreshes it and saves the result for future processes. `auth status` only reads the local session; it does not validate or refresh it against Meta.

## Required Scopes

The server requests these OAuth scopes by default:

| Scope                     | Description                    | Required For     |
| ------------------------- | ------------------------------ | ---------------- |
| `threads_basic`           | Read basic profile info        | ✅ All features  |
| `threads_content_publish` | Create and publish threads     | Creating posts   |
| `threads_manage_insights` | Read analytics and insights    | Analytics        |
| `threads_manage_replies`  | Manage replies to your threads | Reply management |
| `threads_read_replies`    | Read replies to your threads   | Reading replies  |

## Troubleshooting

### "Invalid OAuth Redirect URI"

**Solution**: Make sure you've added `https://threads-mcp.meta:48810/callback` to your Meta App's valid OAuth redirect URIs and **clicked the dropdown suggestion** before saving. Plain `http://localhost` URIs are rejected by Threads.

### "Invalid App ID or App Secret"

**Solution**: Double-check your `THREADS_APP_ID` and `THREADS_APP_SECRET`. Make sure there are no extra spaces or quotes.

### Browser doesn't open automatically

**Solution**: The OAuth URL will be printed to the console. Copy and paste it into your browser manually.

### "Address already in use" (Port 48810)

**Solution**: Another process is using port 48810. You can either:

1. Stop the other process
2. Wait a few seconds and try again
3. Use a custom port by setting `THREADS_OAUTH_PORT` environment variable

### "Token expired"

**Solution**: Run `threads-mcp auth login` again. If you signed in to a different account, restart MCP before using it.

### "OAuth token store is locked"

Use the same local store from CLI and MCP on the same machine and process namespace. A later writer reclaims locks whose owner PID no longer exists. If the OS has reused the PID, or the lock predates owner tracking, remove it only after stopping all processes using that store.

### Token not refreshing automatically

**Solution**:

1. Make sure you're using `THREADS_APP_ID` and `THREADS_APP_SECRET` (not manual tokens)
2. Check that `.threads-token.json` exists and is readable
3. Verify the token hasn't been manually modified

### Claude Desktop doesn't show the server

**Solution**:

1. Check Claude Desktop logs for errors
2. Verify your `claude_desktop_config.json` syntax is correct
3. Make sure you fully restarted Claude Desktop (quit and reopen)
4. Try running `npx @pegasusheavy/threads-mcp` in your terminal to see detailed error messages

## Security Best Practices

1. **Never commit secrets**: Add `.threads-token.json` and any `.env` files to `.gitignore`
2. **Use environment variables**: Store `THREADS_APP_SECRET` in environment variables, not in code
3. **Reauthorize if needed**: Run `threads-mcp auth login` from your own terminal
4. **Monitor app usage**: Check Meta's developer dashboard for unusual activity
5. **Use HTTPS in production**: For production deployments, use HTTPS redirect URIs
6. **Scope principle of least privilege**: Only request the scopes you actually need

## Port Number

The OAuth callback server uses port **48810** by default. This high port number is chosen to avoid conflicts with common development servers (3000, 8080, etc.).

You can customize the port by setting the `THREADS_OAUTH_PORT` environment variable:

```json
{
  "mcpServers": {
    "threads": {
      "command": "npx",
      "args": ["-y", "@pegasusheavy/threads-mcp"],
      "env": {
        "THREADS_APP_ID": "your-app-id",
        "THREADS_APP_SECRET": "your-app-secret",
        "THREADS_OAUTH_PORT": "12345"
      }
    }
  }
}
```

Remember to update your Meta App's redirect URI to match: `https://threads-mcp.meta:YOUR_PORT/callback`

## Additional Resources

- [Threads API Documentation](https://developers.facebook.com/docs/threads)
- [Meta OAuth Documentation](https://developers.facebook.com/docs/facebook-login/guides/access-tokens)
- [Threads API Permissions](https://developers.facebook.com/docs/threads/overview#permissions)
- [GitHub Repository](https://github.com/pegasusheavy/threads-mcp)

## Need Help?

- 🐛 [Report an issue](https://github.com/pegasusheavy/threads-mcp/issues)
- 📚 [Read the main README](../README.md)
- 💬 [MCP Protocol Documentation](https://modelcontextprotocol.io/)
