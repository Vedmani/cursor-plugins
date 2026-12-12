---
name: principle-guard-the-context-window
description: "Apply when context is filling up: large outputs, long files, repeated reads, fan-out planning. Route bulk to subagents; keep summaries in the main thread, not raw payloads."
disable-model-invocation: true
---

# Guard the Context Window

In Claude Code, read [the Claude Code adapter](../../docs/harness/claude-code.md) once per session. In Codex and other hosts, read [the portable adapter](../../docs/harness/codex.md) once per session and open this SKILL.md in full from disk before acting.

**Why:** Context overflow degrades reasoning quality, creates compression artifacts, and halts progress.

**Pattern:**
- **Size phases and cap scope.** Limit files per phase, set turn budgets, account for mechanism costs.
