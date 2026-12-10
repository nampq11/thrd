# Threads plugin for Codex

Extract the ZIP into a persistent directory. Run these commands in a shell and replace the path with the extracted directory.

```sh
codex plugin marketplace add /absolute/path/to/thrd-codex
codex plugin add thrd@thrd-plugins
```

Start a new Codex session and pick `thrd:threads` from the skill picker by typing `$`.

The skill uses a configured Threads MCP server or the `thrd` CLI on your `PATH`. Connect a marketing workspace for draft and scheduling tasks, or set up OAuth for direct access to your Threads account. [Marketing workspace setup](https://github.com/nampq11/thrd/blob/main/docs/MARKETING_WORKSPACE.md) · [OAuth setup](https://github.com/nampq11/thrd/blob/main/docs/OAUTH_SETUP.md)
