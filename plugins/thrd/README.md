# Threads plugin

The `thrd` plugin gives Claude Code and Codex a skill for working with a Threads account or a connected marketing workspace. It uses your configured Threads MCP tools or the `thrd` CLI on your `PATH`.

For persistent installation, add the **repository root** as a marketplace, then install `thrd@thrd-plugins`. To try it in Claude Code for one session, pass this folder to `claude --plugin-dir`. [Installation and packaging](../../README.md#claude-code-and-codex-plugins)

Edit the [canonical Threads skill](../../skills/threads/) and run `npm run sync:plugin-skill` from the repository root to refresh this plugin's bundled copy.
