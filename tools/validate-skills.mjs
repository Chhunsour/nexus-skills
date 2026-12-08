#!/usr/bin/env node
// Validates every skills/*/SKILL.md against the Agent Skills format and checks plugin manifest parity.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const skillsRoot = path.join(repoRoot, "skills");
let failed = false;
const fail = (scope, msg) => {
  console.error(`✗ ${scope}: ${msg}`);
  failed = true;
};

const skillDirs = fs
  .readdirSync(skillsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

for (const dir of skillDirs) {
  let skillFailed = false;
  const failSkill = (msg) => {
    skillFailed = true;
    fail(dir, msg);
  };
  const file = path.join(skillsRoot, dir, "SKILL.md");
  if (!fs.existsSync(file)) {
    failSkill("missing SKILL.md");
    continue;
  }
  const text = fs.readFileSync(file, "utf8");
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!fm) {
    failSkill("missing YAML frontmatter");
    continue;
  }
  const field = (k) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(fm[1])?.[1]?.trim();
  const name = field("name");
  const description = field("description");
  if (name !== dir) failSkill(`name "${name}" must equal folder name`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name ?? "") || name.length > 64) {
    failSkill("name must be lowercase-hyphenated, ≤64 chars");
  }
  if (!description) failSkill("missing description");
  else if (description.length > 1024) failSkill(`description is ${description.length} chars (max 1024)`);
  for (const ref of text.matchAll(/`((?:scripts|references)\/[\w.-]+)`/g)) {
    if (!fs.existsSync(path.join(skillsRoot, dir, ref[1]))) failSkill(`references missing file ${ref[1]}`);
  }
  if (!skillFailed) console.log(`✓ ${dir}`);
}

const manifestPath = path.join(repoRoot, ".claude-plugin", "marketplace.json");
if (fs.existsSync(manifestPath)) {
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const registered = new Set();
    for (const plugin of manifest.plugins ?? []) {
      for (const rel of plugin.skills ?? []) {
        const resolved = path.resolve(repoRoot, rel);
        if (!fs.existsSync(path.join(resolved, "SKILL.md"))) {
          fail("marketplace.json", `lists missing skill "${rel}"`);
        } else {
          registered.add(path.basename(resolved));
        }
      }
    }
    for (const dir of skillDirs) {
      if (!registered.has(dir)) fail("marketplace.json", `missing registration for "./skills/${dir}"`);
    }
    if (!failed) console.log("✓ marketplace.json");
  } catch (error) {
    fail("marketplace.json", `invalid JSON: ${error.message}`);
  }
}

process.exit(failed ? 1 : 0);
