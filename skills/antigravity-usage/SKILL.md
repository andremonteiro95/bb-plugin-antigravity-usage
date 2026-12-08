---
name: antigravity-usage
description: Find Google Antigravity model quotas in BB's Provider usage panel.
---

# Antigravity usage

Open Provider usage from the sidebar footer and select the machine that runs
Antigravity CLI. The Antigravity tab shows the percentage used for each model
group and quota window, with a reset time when Google reports one. Use the
panel's refresh button to fetch a current reading.

The selected machine needs Antigravity CLI 1.5.22 or later and a Google account
signed in to the CLI. To troubleshoot, run `agy usage --json` on that machine.
The plugin reads only the report's model quotas and does not receive credentials.
