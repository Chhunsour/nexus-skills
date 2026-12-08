#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const mcpScript = path.join(repoRoot, "shared", "scripts", "nexus-mcp.mjs");
const apiScript = path.join(repoRoot, "shared", "scripts", "nexus-api.mjs");
const doctorScript = path.join(repoRoot, "skills", "nexus-setup", "scripts", "nexus-doctor.mjs");
const validatorScript = path.join(repoRoot, "tools", "validate-skills.mjs");

function runNode(scriptPath, args = [], env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 10_000,
  });
}

function runNodeAsync(scriptPath, args = [], env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: repoRoot,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out running ${scriptPath}`));
    }, 10_000);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function createMockMcpBinary(dir, { allowConnectors = ["claude", "codex", "antigravity", "gemini", "mcp", "chatgpt"] } = {}) {
  const binPath = path.join(dir, "mock-nexus.mjs");
  const script = `#!/usr/bin/env node
import readline from "node:readline";
const connector = process.argv[process.argv.indexOf("--mcp") + 1];
const allowed = ${JSON.stringify(allowConnectors)};
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    if (!allowed.includes(connector)) {
      console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: "Local memory access is disabled for this agent." } }));
      return;
    }
    console.log(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: msg.params?.protocolVersion ?? "2025-11-25", serverInfo: { name: "mock-nexus", version: "0.1.0-test" }, capabilities: {} },
    }));
  } else if (msg.method === "tools/list") {
    console.log(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { tools: [{ name: "search_memory", description: "Mock search" }, { name: "update_task", description: "Mock task update" }] },
    }));
  } else if (msg.method === "tools/call") {
    const payload = { connector, tool: msg.params.name, arguments: msg.params.arguments };
    console.log(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
    }));
  }
});
`;
  fs.writeFileSync(binPath, script, { mode: 0o755 });
  return binPath;
}

test("validate-skills.mjs passes on the repository", () => {
  const result = runNode(validatorScript);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /✓ nexus-memory/);
  assert.match(result.stdout, /✓ nexus-handover/);
  assert.match(result.stdout, /✓ marketplace\.json/);
});

test("nexus-mcp.mjs validates CLI flags and required arguments", () => {
  assert.equal(runNode(mcpScript, ["--help"]).status, 0);

  const badConnector = runNode(mcpScript, ["--as", "unknown", "tools"]);
  assert.equal(badConnector.status, 1);
  assert.match(badConnector.stderr, /Unknown connector/);

  const missingFlagVal = runNode(mcpScript, ["conflicts", "--title"]);
  assert.equal(missingFlagVal.status, 1);
  assert.match(missingFlagVal.stderr, /Missing value for --title/);

  const missingConflicts = runNode(mcpScript, ["conflicts", "--title", "Only title"]);
  assert.equal(missingConflicts.status, 1);
  assert.match(missingConflicts.stderr, /conflicts needs --title and --body/);

  const missingTaskStatus = runNode(mcpScript, ["task-update", "t-1"]);
  assert.equal(missingTaskStatus.status, 1);
  assert.match(missingTaskStatus.stderr, /task-update needs --status/);

  const badTaskVersion = runNode(mcpScript, ["task-update", "t-1", "--status", "done", "--version", "abc"]);
  assert.equal(badTaskVersion.status, 1);
  assert.match(badTaskVersion.stderr, /--version must be an integer/);

  const badSearchMode = runNode(mcpScript, ["search", "auth", "--mode", "fuzzy"]);
  assert.equal(badSearchMode.status, 1);
  assert.match(badSearchMode.stderr, /Invalid --mode/);

  const badOutcomeStatus = runNode(mcpScript, ["outcome", "--title", "T", "--summary", "S", "--status", "ok"]);
  assert.equal(badOutcomeStatus.status, 1);
  assert.match(badOutcomeStatus.stderr, /Invalid --status/);

  const badBlocker = runNode(mcpScript, ["blocker", "--title", "T"]);
  assert.equal(badBlocker.status, 1);
  assert.match(badBlocker.stderr, /blocker needs --title and --details/);

  const badCallArray = runNode(mcpScript, ["call", "search_memory", "[1,2]"]);
  assert.equal(badCallArray.status, 1);
  assert.match(badCallArray.stderr, /must be a JSON object/);
});

test("nexus-mcp.mjs round-trips MCP tool calls against a mock stdio server", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-skills-mcp-"));
  try {
    const mockBin = createMockMcpBinary(tmpDir);

    const toolsRes = runNode(mcpScript, ["--app", mockBin, "--as", "antigravity", "tools"]);
    assert.equal(toolsRes.status, 0, toolsRes.stderr);
    assert.match(toolsRes.stdout, /search_memory\tMock search/);
    assert.match(toolsRes.stdout, /update_task\tMock task update/);

    const searchRes = runNode(mcpScript, ["--app", mockBin, "--as=gemini", "--project", "p-1", "search", "oauth", "--mode", "fts"]);
    assert.equal(searchRes.status, 0, searchRes.stderr);
    const searchData = JSON.parse(searchRes.stdout);
    assert.equal(searchData.connector, "gemini");
    assert.equal(searchData.tool, "search_memory");
    assert.deepEqual(searchData.arguments, { query: "oauth", project_id: "p-1", mode: "fts" });

    const taskRes = runNode(mcpScript, [
      "--app", mockBin,
      "task-update", "t-42",
      "--status", "in_progress",
      "--checkpoint", "Added unit tests",
      "--version", "3",
    ]);
    assert.equal(taskRes.status, 0, taskRes.stderr);
    const taskData = JSON.parse(taskRes.stdout);
    assert.equal(taskData.tool, "update_task");
    assert.deepEqual(taskData.arguments, {
      task_id: "t-42",
      status: "in_progress",
      checkpoint: "Added unit tests",
      expected_version: 3,
    });

    const handoverRes = runNode(mcpScript, [
      "--app", mockBin,
      "handover",
      "--project", "p-1",
      "--to", "codex",
      "--task", "t-42",
      "--title", "Continue refactor",
      "--summary", "Core parser updated",
      "--files", "src/a.ts, src/b.ts",
      "--commits", "abc123,def456",
      "--tests", "12 passed",
      "--blockers", "none",
      "--next", "Wire UI",
    ]);
    assert.equal(handoverRes.status, 0, handoverRes.stderr);
    const handoverData = JSON.parse(handoverRes.stdout);
    assert.equal(handoverData.tool, "create_handover");
    assert.deepEqual(handoverData.arguments.modified_files, ["src/a.ts", "src/b.ts"]);
    assert.deepEqual(handoverData.arguments.commits, ["abc123", "def456"]);
    assert.equal(handoverData.arguments.task_record_id, "t-42");

    const proposeRes = runNode(mcpScript, [
      "--app", mockBin,
      "propose",
      "--action", "link",
      "--title", "Link fix to issue",
      "--body", "Fixes timeout",
      "--target", "r-1",
      "--related", "r-2",
      "--relationship", "solved by",
    ]);
    assert.equal(proposeRes.status, 0, proposeRes.stderr);
    const proposeData = JSON.parse(proposeRes.stdout);
    assert.equal(proposeData.tool, "propose_memory");
    assert.equal(proposeData.arguments.related_record_id, "r-2");
    assert.equal(proposeData.arguments.relationship, "solved by");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("nexus-doctor.mjs treats any enabled connector (including antigravity) as desktop-ready", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-skills-doc-"));
  try {
    assert.equal(runNode(doctorScript, ["--help"]).status, 0);

    const mockBin = createMockMcpBinary(tmpDir, { allowConnectors: ["antigravity"] });
    const res = runNode(doctorScript, ["--app", mockBin, "--json"], {
      NEXUS_API_URL: "http://127.0.0.1:1",
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const report = JSON.parse(res.stdout);
    assert.equal(report.desktop.claude.ok, false);
    assert.equal(report.desktop.codex.ok, false);
    assert.equal(report.desktop.antigravity.ok, true);
    assert.equal(report.ready.desktop, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("nexus-api.mjs sends agent headers and handles projects/context/outcome routes", async () => {
  assert.equal(runNode(apiScript, ["--help"]).status, 0);

  const missingToken = runNode(apiScript, ["projects"], {
    NEXUS_AGENT_TOKEN: "",
    NEXUS_ENV_FILE: "/nonexistent/nexus.env",
    HOME: os.tmpdir(),
  });
  assert.equal(missingToken.status, 2);

  const received = [];
  const server = http.createServer((req, res) => {
    let rawBody = "";
    req.on("data", (chunk) => (rawBody += chunk));
    req.on("end", () => {
      received.push({
        method: req.method,
        url: req.url,
        auth: req.headers.authorization,
        actor: req.headers["x-nexus-actor"],
        body: rawBody ? JSON.parse(rawBody) : null,
      });
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/memory/projects") {
        res.end(JSON.stringify({ projects: [{ id: "p-1", slug: "demo", name: "Demo", memoryCount: 4 }] }));
      } else if (req.url === "/api/memory/outcomes") {
        res.end(JSON.stringify({ runId: "run-9", memory: { id: "m-99" } }));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ message: "not found" }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const env = {
      NEXUS_API_URL: `http://127.0.0.1:${port}`,
      NEXUS_AGENT_TOKEN: "test-agent-token",
    };

    const projRes = await runNodeAsync(apiScript, ["projects", "--json", "--agent", "codex"], env);
    assert.equal(projRes.status, 0, projRes.stderr);
    const projects = JSON.parse(projRes.stdout);
    assert.equal(projects[0].slug, "demo");

    const outRes = await runNodeAsync(
      apiScript,
      ["outcome", "demo", "succeeded", "Ship tests", "All checks green", "--related", "m-1,m-2", "--agent", "codex"],
      env,
    );
    assert.equal(outRes.status, 0, outRes.stderr);
    assert.match(outRes.stdout, /Recorded as memory m-99/);

    const outcomeReq = received.find((r) => r.url === "/api/memory/outcomes");
    assert.equal(outcomeReq.auth, "Bearer test-agent-token");
    assert.equal(outcomeReq.actor, "codex");
    assert.deepEqual(outcomeReq.body.relatedMemoryIds, ["m-1", "m-2"]);
  } finally {
    server.close();
  }
});
