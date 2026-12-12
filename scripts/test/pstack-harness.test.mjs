import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const read = (path) => readFileSync(path, "utf8");
const catalog = JSON.parse(read(join(root, ".agents/plugins/marketplace.json")));
const entry = catalog.plugins.find(({ name }) => name === "pstack");
const tree = resolve(root, entry.source.path);
const source = join(root, "pstack/skills");
const skills = readdirSync(source).filter((name) => existsSync(join(source, name, "SKILL.md")));

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "pstack-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("Codex and Claude install the same package and preserve invocation policy", () => {
  const claude = JSON.parse(read(join(root, ".claude-plugin/marketplace.json")));
  assert.equal(tree, resolve(root, claude.plugins.find(({ name }) => name === "pstack").source));
  assert.equal(entry.source.source, "local");
  assert.equal(JSON.parse(read(join(tree, "plugin.json"))).name, entry.name);
  const agent = "agents/poteto-agent.md";
  const original = read(join(root, "pstack", agent));
  const portable = read(join(tree, agent));
  assert.doesNotMatch(portable, /^model:/m);
  assert.equal(portable.split("\n---\n")[1], original.split("\n---\n")[1]);
  for (const name of skills) {
    const dir = join(tree, "skills", name);
    const skill = read(join(source, name, "SKILL.md"));
    const frontmatter = skill.split("\n---", 1)[0];
    const installed = read(join(dir, "SKILL.md"));
    assert.ok(installed.startsWith(frontmatter + "\n---"), name);
    const policy = join(dir, "agents/openai.yaml");
    const settings = existsSync(policy) ? read(policy) : "";
    const manual = /^policy:$/m.test(settings) && /^ +allow_implicit_invocation: +false *$/m.test(settings);
    assert.equal(manual, frontmatter.includes("disable-model-invocation: true"), name);
    if (Buffer.byteLength(skill) >= 8000 || /Task subagent|agent-transcripts|\.cursor\/|update_state/.test(skill)) {
      const opening = installed.slice(0, 1200);
      assert.ok(opening.includes("../../docs/harness/codex.md"), name);
      assert.ok(opening.includes("../../docs/harness/claude-code.md"), name);
    }
  }
});

test("only the Cursor package reads Cursor history, even with CODEX_HOME set", (t) => {
  const home = sandbox(t);
  mkdirSync(join(home, ".cursor/projects/repo/agent-transcripts"), { recursive: true });
  const stub = (name, script) => writeFileSync(join(home, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  stub("git", 'if [ "$1" = worktree ]; then printf "worktree /repo\\nworktree $HOME\\n"; fi');
  stub("origin", "exit 1");
  stub("gh", "exit 1");
  stub("rg", 'touch "$HOME/scanned"');
  const audit = "skills/poteto-mode/scripts/worktree-audit.sh";
  const cursor = join(root, "pstack");
  const env = { HOME: home, PATH: `${home}:/usr/bin:/bin` };
  function run(pkg, extra, ...flags) {
    return execFileSync(join(pkg, audit), [...flags, "-b", "HEAD", home], { env: { ...env, ...extra }, encoding: "utf8" });
  }
  assert.match(run(tree, {}), /\treview\t/);
  assert.match(run(cursor, { CODEX_THREAD_ID: "thread" }), /\treview\t/);
  assert.match(run(cursor, {}, "--no-transcripts"), /\treview\t/);
  assert.ok(!existsSync(join(home, "scanned")));
  assert.match(run(cursor, { CODEX_HOME: join(home, ".codex") }), /\tsafe\t/);
  assert.ok(existsSync(join(home, "scanned")));
});

// Opt in with PSTACK_TEST_CODEX=1. No model, credentials or existing Codex home required.
test("Codex installs and discovers every namespaced skill", { skip: process.env.PSTACK_TEST_CODEX !== "1" }, async (t) => {
  const home = sandbox(t);
  const env = { HOME: home, CODEX_HOME: join(home, ".codex"), PATH: process.env.PATH };
  mkdirSync(env.CODEX_HOME);
  const options = { cwd: home, env, timeout: 30000 };
  const plugin = `${entry.name}@${catalog.name}`;
  execFileSync("codex", ["plugin", "marketplace", "add", root], options);
  execFileSync("codex", ["plugin", "add", plugin], options);
  const server = spawn("codex", ["app-server", "--stdio"], options);
  const send = (message) => server.stdin.write(JSON.stringify(message) + "\n");
  try {
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "pstack-test", version: "1" } } });
    for await (const line of createInterface({ input: server.stdout })) {
      const { id, result, error } = JSON.parse(line);
      assert.ifError(error);
      if (id === 1) {
        send({ method: "initialized", params: {} });
        send({ id: 2, method: "skills/list", params: { cwds: [home], forceReload: true } });
      }
      if (id === 2) {
        const [row] = result.data;
        assert.deepEqual(row.errors, []);
        const found = row.skills.filter((s) => s.pluginId === plugin && s.enabled);
        assert.deepEqual(found.map((s) => s.name).sort(), skills.map((name) => `pstack:${name}`).sort());
        const setup = found.find((s) => s.name === "pstack:setup-pstack");
        assert.doesNotMatch(setup.description, /always-applied|detects your available models/i);
        return;
      }
    }
    assert.fail("Codex closed before returning skills/list");
  } finally {
    server.kill();
  }
});
