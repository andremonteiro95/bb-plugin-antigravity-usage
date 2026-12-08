# Antigravity Usage for BB

See Antigravity's model-group quotas in BB's existing **Provider usage** panel.
Select a machine and choose **Antigravity** to see how much of each limit you
have used and when Google says it resets.

## Install

```sh
bb plugin install git:https://github.com/andremonteiro95/bb-plugin-antigravity-usage.git@v0.1.8
```

Requirements

- BB 0.51 or newer with its bundled Provider usage plugin enabled.
- [Antigravity CLI 1.5.22 or later](https://antigravity.google/docs/cli/commands/usage/)
  on the machine whose quota you want to see. Put `agy` on PATH or in
  `~/.local/bin`.
- A Google account signed in to the CLI. You can sign in with
  `agy acp --login`.

## How it works

The plugin runs `agy usage --json` on the selected machine. On macOS and Linux,
it also reads the signed-in email and subscription tier from a temporary
Antigravity status-line session. It passes those fields to BB alongside the
quota rows. Antigravity manages its own sign-in credentials.

When BB advertises native Antigravity quota support on a machine, its built-in
collector takes over that machine's reporting.

## Development

Run `npm ci`, `npm run typecheck`, and `npm test`. The tests build the plugin
with the BB CLI. To try the checkout in BB, run `bb plugin install .`.
