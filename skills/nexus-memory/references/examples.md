# Worked examples

## 1. Fixing a bug (Desktop MCP)

User: "The import keeps skipping my notes folder in Atlas, fix it."

```
search_memory {query: "Atlas"}                       → [{id:"p-41", kind:"project", title:"Atlas"} …]
find_solutions {query: "import skips folder", project_id:"p-41"}
  → [{title:"Importer skips hard-linked files by design", memoryType:"bug_resolution", …}]
read_memory {id:"r-907"}                             → body explains the hard-link guard and the fix
```
Agent to user: "NEXUS has a verified note that the importer deliberately skips hard-linked files. Your folder is synced by a tool that hard-links, so that's the cause rather than a bug…"

After fixing (if a real change was made):
```
propose_memory {
  action:"create", kind:"solution", memory_type:"bug_resolution", project_id:"p-41",
  title:"Importer: synced folders using hard links are skipped; copy-on-import option added",
  body:"What: …\nWhy: …\nDetails: src-tauri/src/files.rs …\nEvidence: commit abc123, test files::hardlink_copy\nStatus / follow-ups: none",
  rationale:"Prevents re-diagnosing the same report", tags:"importer,files"
}
```
Agent to user: "Proposed 1 memory to NEXUS ('Importer: synced folders…'). It's in your Review Queue."

## 2. Continuing a project (Server API)

```bash
node scripts/nexus-api.mjs context "Continue working on NEXUS OS: add rate limiting to the API" --agent claude
# → markdown package; stderr: (context package 6f1e…; pass --context 6f1e… …)
node scripts/nexus-api.mjs search nexus-os "rate limit" --agent claude
```
Work proceeds, respecting the Constraints section (e.g. "all services bind to 127.0.0.1").

```bash
node scripts/nexus-api.mjs outcome nexus-os partial "Add API rate limiting" \
  "Added @fastify/rate-limit on /api/memory (60 req/min per token). Not yet applied to /health. Tests: apps/api/src/__tests__/rate.test.ts." \
  --context 6f1e… --related 1c2d…,9a8b… --agent claude
```

## 3. A decision the user made mid-session

User: "Let's drop Redis entirely and keep pg-boss."

```bash
node scripts/nexus-api.mjs search nexus-os "redis" --agent claude     # check for an existing decision
node scripts/nexus-api.mjs remember nexus-os decision "Job queue stays on pg-boss; no Redis" \
  $'What: Background jobs use pg-boss in Postgres; Redis is not added.\nWhy: avoid extra broker memory on the shared Mac; Postgres already durable.\nAlternatives rejected: BullMQ+Redis.\nStatus: decided by owner 2026-11-19 in session.' \
  --tags architecture,constraint --agent claude
```
(Use `$'…'` quoting in bash so `\n` becomes real newlines.) If an older record said otherwise, also `link <new> SUPERSEDES <old> "Owner decision 2026-11-19"`.

## 4. Nothing found

`search_memory` returns `[]`. Say "NEXUS has nothing shared about the payment flow, so I'll work from the code", not "this was never decided". Don't keep searching with dozens of variants. Two or three phrasings is enough.

## 5. Checking for conflicts before an architectural change (Desktop MCP)

User: "Let's move background jobs to an external Redis queue."

```
get_project_instructions {project_id: "p-41"}
check_conflicts {
  project_id: "p-41",
  title: "Move background jobs to Redis",
  body: "Add Redis + BullMQ workers for async video transcoding."
}
  → [{ conflictWith: "r-204", title: "Job queue stays on pg-boss; no Redis", trust: "verified" }]
```
Agent to user: "NEXUS has a verified decision (`r-204`) to keep background jobs on pg-boss without Redis. Do you want to supersede that decision, or keep the new job on pg-boss?"

If an approach fails during investigation, prevent future agents from repeating it:
```
report_blocker {
  project_id: "p-41",
  kind: "failed_approach",
  title: "SQLite WAL checkpoints stall under network-mounted volumes",
  details: "Tested SMB mount on macOS; fsync latency exceeded 4s. Keep library.sqlite3 on local disk."
}
```

## 6. Multi-agent handover across Claude Code and Codex (Desktop MCP)

Agent A finishing a partial task:
```
record_outcome {
  project_id: "p-41",
  title: "Implement token refresh retry guard",
  status: "partial",
  summary: "Refresh mutex and unit tests pass; integration test for 401 replay still pending.",
  modified_files: ["src/auth/refresh.ts", "src/auth/refresh.test.ts"],
  commits: ["c4e91f2"],
  test_results: "vitest src/auth/refresh.test.ts (9 passed)",
  remaining_work: "Add 401 replay integration test"
}
create_handover {
  project_id: "p-41",
  to_agent: "codex",
  title: "Finish 401 replay integration test",
  summary: "Mutex prevents concurrent refreshes; integration suite needs mock 401 sequence.",
  modified_files: ["src/auth/refresh.ts", "src/auth/refresh.test.ts"],
  commits: ["c4e91f2"],
  test_results: "vitest src/auth/refresh.test.ts (9 passed)",
  next_steps: "1. Add two-request 401 replay test in tests/auth.integration.test.ts 2. Run full test suite"
}
```

Agent B resuming in a new session:
```
get_handovers {project_id: "p-41", status: "open"}
list_tasks {project_id: "p-41"}
update_task {task_id: "t-12", status: "in_progress", checkpoint: "Picked up 401 replay test", expected_version: 3}
```
Verify `git status`, `git log -1 c4e91f2`, and the modified files locally before writing code.
