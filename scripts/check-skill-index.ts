/**
 * Keep the agent skill set discoverable and well-formed.
 *
 * Skills are how repeatable work classes are handed to agents, but an agent
 * only ever finds a skill through an index: the capability table in
 * `docs/agents/custom-capabilities.md`, which is the repo's one routing table
 * (`AGENTS.md` links to it rather than keeping its own), or the MCP surface.
 * The table is maintained by hand, so a skill added without a row is
 * invisible — the work class it encodes gets re-derived from scratch every
 * time. Skills exist to remove exactly that cost.
 *
 * `check-doc-references.ts` verifies that links in the docs point at files
 * that exist. This is the other direction: that files which exist are
 * reachable from the docs.
 *
 * Checks per `.agent/skills/<dir>/SKILL.md`:
 *   1. YAML frontmatter with `name` and a non-trivial `description`
 *   2. `name` matches the directory (routing tables address skills by path,
 *      and a mismatch makes the two ways of naming a skill disagree)
 *   3. the skill is listed in the capability index
 *   4. the skill is served over MCP (`scripts/mcp-shared.ts`), so clients
 *      reaching the repo that way see the same skill set as a CLI agent
 *   5. the skill is linked from `.claude/skills/`, the only place Claude Code
 *      loads skills from
 *
 * `guard-agent-work` states requirement 4 as a manual checklist item, which is
 * exactly as reliable as it sounds: the skill added alongside this guard was
 * itself missed. A checklist that can be enforced should be.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';

const SKILLS_ROOT = '.agent/skills';
const CAPABILITY_INDEX = 'docs/agents/custom-capabilities.md';
const MCP_SURFACE = 'scripts/mcp-shared.ts';
const CLAUDE_SKILLS = '.claude/skills';
/** Long enough to say when the skill applies, not just restate its name. */
const MIN_DESCRIPTION_LENGTH = 40;

const offenders: string[] = [];

const capabilityIndex = existsSync(CAPABILITY_INDEX)
  ? readFileSync(CAPABILITY_INDEX, 'utf8')
  : '';
if (!capabilityIndex) {
  console.error(`✖ Missing capability index: ${CAPABILITY_INDEX}`);
  process.exit(1);
}

const mcpSurface = existsSync(MCP_SURFACE)
  ? readFileSync(MCP_SURFACE, 'utf8')
  : '';
if (!mcpSurface) {
  console.error(`✖ Missing MCP surface: ${MCP_SURFACE}`);
  process.exit(1);
}

const skillDirs = readdirSync(SKILLS_ROOT).filter((entry) =>
  statSync(join(SKILLS_ROOT, entry)).isDirectory(),
);

for (const dir of skillDirs) {
  const skillPath = join(SKILLS_ROOT, dir, 'SKILL.md');
  if (!existsSync(skillPath)) {
    offenders.push(`${dir}/ has no SKILL.md`);
    continue;
  }

  const source = readFileSync(skillPath, 'utf8');
  const frontmatter = source.match(/^---\n([\s\S]*?)\n---/);
  if (!frontmatter) {
    offenders.push(`${dir}/SKILL.md has no YAML frontmatter block`);
    continue;
  }

  const name = frontmatter[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const description = frontmatter[1]
    .match(/^description:\s*(.+)$/m)?.[1]
    ?.trim()
    .replace(/^["']|["']$/g, '');

  if (!name) {
    offenders.push(`${dir}/SKILL.md frontmatter has no \`name\``);
  } else if (name !== dir) {
    offenders.push(
      `${dir}/SKILL.md declares \`name: ${name}\` but lives in \`${dir}/\` — routing tables address skills by directory`,
    );
  }

  if (!description) {
    offenders.push(`${dir}/SKILL.md frontmatter has no \`description\``);
  } else if (description.length < MIN_DESCRIPTION_LENGTH) {
    offenders.push(
      `${dir}/SKILL.md description is too short to route on (${description.length} chars): "${description}"`,
    );
  }

  const skillReference = `${SKILLS_ROOT}/${dir}/SKILL.md`;

  if (!capabilityIndex.includes(skillReference)) {
    offenders.push(
      `${dir} is not listed in ${CAPABILITY_INDEX} — agents will never find it`,
    );
  }

  const link = join(CLAUDE_SKILLS, dir, 'SKILL.md');
  if (!existsSync(link) || realpathSync(link) !== realpathSync(skillPath)) {
    offenders.push(
      `${dir} is not linked for Claude Code — run: ln -s ../../${SKILLS_ROOT}/${dir} ${CLAUDE_SKILLS}/${dir}`,
    );
  }

  // The MCP surface needs three mentions (import, markdownSources entry,
  // agentCapabilities record); requiring the path twice catches a skill that
  // was imported but never registered, which serves no one.
  const mcpMentions = mcpSurface.split(skillReference).length - 1;
  if (mcpMentions < 2) {
    offenders.push(
      `${dir} is not served over MCP — add the import, the \`markdownSources\` entry and the \`agentCapabilities\` record in ${MCP_SURFACE}`,
    );
  }
}

if (offenders.length > 0) {
  console.error(`✖ Found ${offenders.length} skill index problem(s):\n`);
  for (const offender of offenders) console.error(`  ${offender}`);
  console.error(
    `\nAdding a skill means: a row in ${CAPABILITY_INDEX} (the routing ` +
      `table AGENTS.md points to), registration in ${MCP_SURFACE} and a link in ${CLAUDE_SKILLS}.`,
  );
  process.exit(1);
}

console.log(
  `✔ ${skillDirs.length} agent skills are well-formed, indexed, and served over MCP`,
);
