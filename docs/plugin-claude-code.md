# Threads plugin for Claude Code

Extract the ZIP into a persistent directory. Run these commands in a shell and replace the path with the extracted directory.

```sh
claude plugin marketplace add /absolute/path/to/thrd-claude-code
claude plugin install thrd@thrd-plugins
```

Start Claude Code and use `/thrd:threads`. To try the plugin for one session, run `claude --plugin-dir /absolute/path/to/thrd-claude-code`.

The skill uses a configured Threads MCP server or the `thrd` CLI on your `PATH`. Connect a marketing workspace for draft and scheduling tasks, or set up OAuth for direct access to your Threads account. [Marketing workspace setup](https://github.com/nampq11/thrd/blob/main/docs/MARKETING_WORKSPACE.md) · [OAuth setup](https://github.com/nampq11/thrd/blob/main/docs/OAUTH_SETUP.md)
