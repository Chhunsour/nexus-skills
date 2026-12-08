#!/usr/bin/env node
/*
  nexus-mcp: call the NEXUS Desktop MCP connector from any shell, no MCP registration needed.

    node nexus-mcp.mjs tools
    node nexus-mcp.mjs search "<query>" [--project <id>] [--mode hybrid|fts|semantic]
    node nexus-mcp.mjs read <record-id>
    node nexus-mcp.mjs context <project-id>
    node nexus-mcp.mjs goals [--project <id>]
    node nexus-mcp.mjs instructions <project-id>
    node nexus-mcp.mjs related <record-id> [--depth 1|2]
    node nexus-mcp.mjs decisions [--project <id>] [--limit 1-30]
    node nexus-mcp.mjs solutions "<query>" [--project <id>]
    node nexus-mcp.mjs conflicts --title "<title>" --body "<body>" [--project <id>]
    node nexus-mcp.mjs skills [--query "<q>"] [--category "<c>"] [--project <id>]
    node nexus-mcp.mjs skill <skill-id>
    node nexus-mcp.mjs tasks [--project <id>]
    node nexus-mcp.mjs task-update <task-id> --status open|in_progress|blocked|review|done
                                   [--checkpoint "<text>"] [--version <n>]
    node nexus-mcp.mjs handovers [--project <id>] [--status open|claimed|completed|archived]
    node nexus-mcp.mjs handover --title "<t>" --summary "<s>" [--project <id>] [--to <agent>]
                                [--task <task-id>] [--accomplished "<text>"] [--files "a,b"]
                                [--commits "sha1,sha2"] [--tests "<results>"] [--remaining "<text>"]
                                [--blockers "<text>"] [--next "<steps>"]
    node nexus-mcp.mjs outcome --title "<t>" --status succeeded|partial|failed --summary "<s>"
                               [--project <id>] [--files "a,b"] [--commits "sha1,sha2"]
                               [--tests "<results>"] [--remaining "<text>"]
    node nexus-mcp.mjs blocker --title "<t>" --details "<d>" [--project <id>] [--kind blocker|failed_approach]
    node nexus-mcp.mjs remember "<content>" [--title "<title>"] [--type agent_finding] [--project <id>]
                                [--tags "a,b"] [--updates <your-earlier-memory-id>]
    node nexus-mcp.mjs propose --title "<title>" --body "<body>" [--kind memory] [--type agent_finding]
                               [--project <id>] [--action create|update|link] [--target <record-id>]
                               [--related <record-id>] [--relationship "<rel>"]
                               [--rationale "<why>"] [--tags "a,b"]
    node nexus-mcp.mjs call <tool-name> '<json-arguments>'

  Options (or environment):
    --as claude|codex|antigravity|gemini|mcp|chatgpt   connector identity (NEXUS_CONNECTOR, default: claude)
    --app <path>        path to NEXUS.app or its binary  (NEXUS_APP)
    --raw               print the tool's raw text instead of pretty JSON
*/
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const VALID_CONNECTORS = ["claude", "codex", "antigravity", "gemini", "mcp", "chatgpt"];
const VALID_SEARCH_MODES = ["hybrid", "fts", "semantic"];
const VALID_TASK_STATUSES = ["open", "in_progress", "blocked", "review", "done"];
const VALID_HANDOVER_STATUSES = ["open", "claimed", "completed", "archived"];
const VALID_OUTCOME_STATUSES = ["succeeded", "partial", "failed"];
const VALID_BLOCKER_KINDS = ["blocker", "failed_approach"];
const VALID_PROPOSE_ACTIONS = ["create", "update", "link"];
const BOOLEAN_FLAGS = new Set(["raw", "help"]);

function usage(code = 1) {
  const text = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].split("/*")[1];
  (code ? console.error : console.log)(text);
  process.exit(code);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgv(argv) {
  const flags = new Map();
  const positional = [];
  let afterDoubleDash = false;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (afterDoubleDash) {
      positional.push(token);
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (token === "-h") {
      flags.set("help", true);
      continue;
    }
    if (token.startsWith("--") && token.length > 2) {
      const eq = token.indexOf("=");
      if (eq >= 0) {
        flags.set(token.slice(2, eq), token.slice(eq + 1));
        continue;
      }
      const name = token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags.set(name, true);
        continue;
      }
      if (i + 1 >= argv.length) fail(`Missing value for --${name}.`);
      flags.set(name, argv[++i]);
      continue;
    }
    positional.push(token);
  }
  return { flags, positional };
}

function findBinary(hint) {
  const candidates = hint
    ? [hint, path.join(hint, "Contents", "MacOS", "nexus")]
    : [
        "/Applications/NEXUS.app/Contents/MacOS/nexus",
        path.join(os.homedir(), "Applications", "NEXUS.app", "Contents", "MacOS", "nexus"),
        path.join(os.homedir(), "Side Project", "Nexus", "NEXUS.app", "Contents", "MacOS", "nexus"),
      ];
  return candidates.find((p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
}

function csvList(value) {
  if (!value) return undefined;
  const items = value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}

function parseInteger(value, flagName, { min, max } = {}) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) fail(`--${flagName} must be an integer.`);
  const num = Number(value);
  if (min !== undefined && num < min) fail(`--${flagName} must be at least ${min}.`);
  if (max !== undefined && num > max) fail(`--${flagName} must be at most ${max}.`);
  return num;
}

function validateEnum(value, allowed, label) {
  if (value !== undefined && !allowed.includes(value)) {
    fail(`Invalid ${label} "${value}". Allowed: ${allowed.join(", ")}.`);
  }
  return value;
}

const { flags, positional } = parseArgv(process.argv.slice(2));
const flag = (name) => {
  const value = flags.get(name);
  return typeof value === "string" ? value : undefined;
};
const raw = flags.get("raw") === true;
const [command, ...rest] = positional;
if (flags.get("help") === true || command === "help") usage(0);
if (!command) usage(1);

const connector = flag("as") ?? process.env.NEXUS_CONNECTOR ?? "claude";
if (!VALID_CONNECTORS.includes(connector)) {
  fail(`Unknown connector "${connector}". Valid connectors: ${VALID_CONNECTORS.join(", ")}.`);
}

function session(binaryPath, calls) {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, ["--mcp", connector], { stdio: ["pipe", "pipe", "pipe"] });
    const replies = new Map();
    let buffer = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("NEXUS did not answer within 20 seconds."));
    }, 20_000);
    const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        replies.set(msg.id, msg);
        if (msg.id === 1 && msg.error) {
          finish();
          return;
        }
        if (msg.id === 1) {
          send({ method: "notifications/initialized" });
          calls.forEach((call, index) => send({ id: index + 2, ...call }));
        }
        if (replies.size === calls.length + 1) finish();
      }
    });
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", () => {
      clearTimeout(timer);
      const init = replies.get(1);
      if (!init) return reject(new Error(stderr.trim() || "NEXUS closed the connection before it initialized."));
      if (init.error) return reject(new Error(init.error.message));
      resolve(calls.map((_, index) => replies.get(index + 2)));
    });
    function finish() {
      child.stdin.end();
    }
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "nexus-skills", version: "2.0.0" } } });
  });
}

function toolCall(name, argumentsObject) {
  return { method: "tools/call", params: { name, arguments: argumentsObject } };
}

function compact(object) {
  return Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined && v !== ""));
}

let request;
switch (command) {
  case "tools":
    request = { method: "tools/list", params: {} };
    break;
  case "search":
    if (!rest[0]) usage();
    request = toolCall(
      "search_memory",
      compact({
        query: rest[0],
        project_id: flag("project"),
        mode: validateEnum(flag("mode"), VALID_SEARCH_MODES, "--mode"),
      }),
    );
    break;
  case "read":
    if (!rest[0]) usage();
    request = toolCall("read_memory", { id: rest[0] });
    break;
  case "context":
    if (!rest[0]) usage();
    request = toolCall("get_project_context", { project_id: rest[0] });
    break;
  case "goals":
    request = toolCall("get_user_goals", compact({ project_id: flag("project") }));
    break;
  case "instructions":
    if (!rest[0]) usage();
    request = toolCall("get_project_instructions", { project_id: rest[0] });
    break;
  case "related":
    if (!rest[0]) usage();
    request = toolCall(
      "explore_relationships",
      compact({ id: rest[0], depth: parseInteger(flag("depth"), "depth", { min: 1, max: 2 }) }),
    );
    break;
  case "decisions":
    request = toolCall(
      "list_recent_decisions",
      compact({ project_id: flag("project"), limit: parseInteger(flag("limit"), "limit", { min: 1, max: 30 }) }),
    );
    break;
  case "solutions":
    if (!rest[0]) usage();
    request = toolCall("find_solutions", compact({ query: rest[0], project_id: flag("project") }));
    break;
  case "conflicts": {
    const title = flag("title");
    const body = flag("body");
    if (!title || !body) fail("conflicts needs --title and --body.");
    request = toolCall("check_conflicts", compact({ title, body, project_id: flag("project") }));
    break;
  }
  case "skills":
    request = toolCall("discover_skills", compact({ query: flag("query"), category: flag("category"), project_id: flag("project") }));
    break;
  case "skill":
    if (!rest[0]) usage();
    request = toolCall("get_skill", { id: rest[0] });
    break;
  case "tasks":
    request = toolCall("list_tasks", compact({ project_id: flag("project") }));
    break;
  case "task-update": {
    if (!rest[0]) fail("task-update needs <task-id> and --status.");
    const status = validateEnum(flag("status"), VALID_TASK_STATUSES, "--status");
    if (!status) fail("task-update needs --status (open|in_progress|blocked|review|done).");
    request = toolCall(
      "update_task",
      compact({
        task_id: rest[0],
        status,
        checkpoint: flag("checkpoint"),
        expected_version: parseInteger(flag("version"), "version", { min: 0 }),
      }),
    );
    break;
  }
  case "handovers":
    request = toolCall(
      "get_handovers",
      compact({
        project_id: flag("project"),
        status: validateEnum(flag("status"), VALID_HANDOVER_STATUSES, "--status"),
      }),
    );
    break;
  case "handover": {
    const title = flag("title");
    const summary = flag("summary");
    if (!title || !summary) fail("handover needs --title and --summary.");
    request = toolCall(
      "create_handover",
      compact({
        project_id: flag("project"),
        to_agent: flag("to"),
        task_record_id: flag("task"),
        title,
        summary,
        accomplished: flag("accomplished"),
        modified_files: csvList(flag("files")),
        commits: csvList(flag("commits")),
        test_results: flag("tests"),
        remaining_work: flag("remaining"),
        blockers: flag("blockers"),
        next_steps: flag("next"),
      }),
    );
    break;
  }
  case "outcome": {
    const title = flag("title");
    const summary = flag("summary");
    const status = validateEnum(flag("status") ?? "succeeded", VALID_OUTCOME_STATUSES, "--status");
    if (!title || !summary) fail("outcome needs --title and --summary.");
    request = toolCall(
      "record_outcome",
      compact({
        project_id: flag("project"),
        title,
        status,
        summary,
        modified_files: csvList(flag("files")),
        commits: csvList(flag("commits")),
        test_results: flag("tests"),
        remaining_work: flag("remaining"),
      }),
    );
    break;
  }
  case "blocker": {
    const title = flag("title");
    const details = flag("details");
    const kind = validateEnum(flag("kind") ?? "blocker", VALID_BLOCKER_KINDS, "--kind");
    if (!title || !details) fail("blocker needs --title and --details.");
    request = toolCall("report_blocker", compact({ project_id: flag("project"), title, details, kind }));
    break;
  }
  case "remember":
    if (!rest[0]) usage();
    request = toolCall(
      "remember",
      compact({ content: rest[0], title: flag("title"), memory_type: flag("type"), project_id: flag("project"), tags: flag("tags"), updates: flag("updates") }),
    );
    break;
  case "propose": {
    const action = validateEnum(flag("action") ?? "create", VALID_PROPOSE_ACTIONS, "--action");
    const proposal = compact({
      action,
      title: flag("title"),
      body: flag("body"),
      kind: flag("kind"),
      memory_type: flag("type"),
      project_id: flag("project"),
      target_record_id: flag("target"),
      related_record_id: flag("related"),
      relationship: flag("relationship"),
      rationale: flag("rationale"),
      tags: flag("tags"),
    });
    if (!proposal.title || !proposal.body) fail("propose needs --title and --body.");
    request = toolCall("propose_memory", proposal);
    break;
  }
  case "call": {
    if (!rest[0]) usage();
    let parsed = {};
    try {
      parsed = rest[1] ? JSON.parse(rest[1]) : {};
    } catch {
      fail("The arguments must be a JSON object, e.g. '{\"query\":\"auth\"}'.");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      fail("The arguments must be a JSON object, e.g. '{\"query\":\"auth\"}'.");
    }
    request = toolCall(rest[0], parsed);
    break;
  }
  default:
    usage();
}

const binary = findBinary(flag("app") ?? process.env.NEXUS_APP);
if (!binary) {
  console.error("NEXUS Desktop was not found. Install NEXUS.app in /Applications or pass --app <path> (or set NEXUS_APP).");
  process.exit(2);
}

try {
  const [reply] = await session(binary, [request]);
  if (!reply) throw new Error("NEXUS returned no reply.");
  if (reply.error) throw new Error(reply.error.message);
  if (command === "tools") {
    for (const tool of reply.result.tools) console.log(`${tool.name}\t${tool.description}`);
  } else {
    const text = reply.result?.content?.map((c) => c.text).join("\n") ?? "";
    if (raw) console.log(text);
    else {
      try {
        const value = JSON.parse(text);
        console.log(JSON.stringify(value, null, 2));
        if (Array.isArray(value) && value.length === 0 && command !== "propose") {
          console.error("(No results. Agents only see records the owner has verified and shared, plus memories they saved with remember; empty is not proof of absence.)");
        }
      } catch {
        console.log(text);
      }
    }
  }
} catch (error) {
  console.error(`NEXUS: ${error.message}`);
  process.exit(1);
}
