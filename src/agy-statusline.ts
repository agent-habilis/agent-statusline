#!/usr/bin/env bun
// A powerline-style statusline for Antigravity CLI (agy), run as a single Bun
// process. Registered via the `statusLine` key in
// ~/.gemini/antigravity-cli/settings.json; agy invokes the command via `sh -c`,
// pipes the session JSON to stdin, and renders stdout (ANSI colors included)
// at the bottom of the TUI.

import * as fs from 'node:fs';

const HOME_DIRECTORY = process.env.HOME ?? '';

// ── Powerline glyphs ─────────────────────────────────────────────────
const pillLeft = '\u{e0b6}';
const pillRight = '\u{e0b4}';

// ── Colors (Tokyo Night) ─────────────────────────────────────────────
const darkForeground = '\x1b[38;2;26;27;38m';
const reset = '\x1b[0m';

const yellowBackground = '\x1b[48;2;224;175;104m';
const yellowForeground = '\x1b[38;2;224;175;104m';
const darkYellowBackground = '\x1b[48;2;178;140;83m';
const darkYellowForeground = '\x1b[38;2;178;140;83m';
const orangeBackground = '\x1b[48;2;255;158;100m';
const orangeForeground = '\x1b[38;2;255;158;100m';
const redBackground = '\x1b[48;2;247;118;142m';
const redForeground = '\x1b[38;2;247;118;142m';
const blueBackground = '\x1b[48;2;118;159;240m';
const blueForeground = '\x1b[38;2;118;159;240m';
const greenBackground = '\x1b[48;2;158;206;106m';
const greenForeground = '\x1b[38;2;158;206;106m';
const purpleBackground = '\x1b[48;2;187;154;247m';
const purpleForeground = '\x1b[38;2;187;154;247m';
const darkPurpleBackground = '\x1b[48;2;157;124;216m';
const darkPurpleForeground = '\x1b[38;2;157;124;216m';
const tealBackground = '\x1b[48;2;115;218;202m';
const tealForeground = '\x1b[38;2;115;218;202m';
const darkTealBackground = '\x1b[48;2;82;170;156m';
const darkTealForeground = '\x1b[38;2;82;170;156m';
const cyanBackground = '\x1b[48;2;86;207;235m';
const cyanForeground = '\x1b[38;2;86;207;235m';
const pinkBackground = '\x1b[48;2;243;139;168m';
const pinkForeground = '\x1b[38;2;243;139;168m';
const darkPinkBackground = '\x1b[48;2;194;111;134m';
const darkPinkForeground = '\x1b[38;2;194;111;134m';

// ── Nerd Font icons ──────────────────────────────────────────────────
const brainIcon = '\u{f01a7}';
const memoryIcon = '\u{f035b}';
const boltIcon = '\u{f140c}';
const directoryIcon = '\u{f0256}';
const branchIcon = '\u{f062c}';
const gaugeIcon = '\u{f029a}';
const gaugeLowIcon = '\u{f0298}';
const chatIcon = '\u{f0ede}';
const robotIcon = '\u{f167a}';
const peopleIcon = '\u{f0849}';
const roleIcon = '\u{f05b5}';
const taskIcon = '\u{f0493}';
const clipboardIcon = '\u{f0192}';
const playIcon = '\u{f040a}';
const editIcon = '\u{f03eb}';
const shieldIcon = '\u{f0498}';

// ── Helpers ──────────────────────────────────────────────────────────
function readJsonFile(path: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function readProcessField(field: string, processId: string): string {
  try {
    const output = Bun.spawnSync(['ps', '-o', `${field}=`, '-p', processId], { stderr: 'ignore' });
    return output.stdout.toString().trim();
  } catch {
    return '';
  }
}

// Fish-style contraction: every parent directory shrinks to its first
// character (two for dotfiles, so `.config` stays distinguishable), while the
// leaf keeps its full name.
function contractDirectory(directory: string): string {
  if (directory === '...' || directory === '/') return directory;
  if (directory === HOME_DIRECTORY) return '~';
  const withHomeTilde =
    HOME_DIRECTORY && directory.startsWith(`${HOME_DIRECTORY}/`)
      ? `~/${directory.slice(HOME_DIRECTORY.length + 1)}`
      : directory;
  const pathParts = withHomeTilde.split('/');
  const lastIndex = pathParts.length - 1;
  let contracted = '';
  pathParts.forEach((pathPart, index) => {
    let segment: string;
    if (index === lastIndex || pathPart === '') segment = pathPart;
    else if (/^\..+/.test(pathPart)) segment = pathPart.slice(0, 2);
    else segment = pathPart.slice(0, 1);
    contracted = index === 0 ? segment : `${contracted}/${segment}`;
  });
  return contracted;
}

// Strip trailing effort labels from the model display name so the model pill
// stays bare ("Gemini 4 Neon (High)" -> "Gemini 4 Neon") and surface the
// effort level in its own pill. Prefer the explicit `model.effort` field when
// present, falling back to any effort suffix stripped from the display name.
const PAREN_EFFORT_PATTERN = /\s*\((Low|Medium|High|XHigh|Max|Minimal|Thinking|Fast)\)\s*$/i;
const BARE_EFFORT_PATTERN = /\s+(Low|Medium|High|XHigh|Max|Minimal|Thinking|Fast)\s*$/i;

function stripEffortSuffix(text: string): { bare: string; effort: string } {
  let bare = text;
  let effort = '';

  while (true) {
    const parenMatch = bare.match(PAREN_EFFORT_PATTERN);
    if (parenMatch) {
      if (!effort) effort = parenMatch[1].toLowerCase();
      bare = bare.slice(0, parenMatch.index).trim();
      continue;
    }
    const bareMatch = bare.match(BARE_EFFORT_PATTERN);
    if (bareMatch) {
      if (!effort) effort = bareMatch[1].toLowerCase();
      bare = bare.slice(0, bareMatch.index).trim();
      continue;
    }
    break;
  }

  return { bare, effort };
}

function parseModelAndEffort(model: any): { modelName: string; effortLevel: string } {
  const displayParsed = stripEffortSuffix(String(model?.display_name || model?.id || '...'));
  const idParsed = typeof model?.id === 'string' ? stripEffortSuffix(model.id) : { bare: '', effort: '' };
  const explicitEffort =
    typeof model?.effort === 'string' ? model.effort.trim().toLowerCase() : '';

  return {
    modelName: displayParsed.bare || '...',
    effortLevel: explicitEffort || displayParsed.effort || idParsed.effort,
  };
}

function parseMode(session: any): string {
  const candidates = [
    session?.cycle_mode,
    session?.mode,
    session?.agent_mode,
    session?.agentMode,
    session?.permission_mode,
    session?.approval_mode,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().toLowerCase();
    }
    if (candidate && typeof candidate === 'object') {
      const nested = candidate.name ?? candidate.id ?? candidate.mode;
      if (typeof nested === 'string' && nested.trim()) {
        return nested.trim().toLowerCase();
      }
    }
  }
  if (session?.plan_mode === true) return 'plan';
  return '';
}

function quotaUsedPercent(bucket: any): number | null {
  const remaining = Number(bucket?.remaining_fraction);
  if (!Number.isFinite(remaining)) return null;
  const clamped = Math.min(1, Math.max(0, remaining));
  return Math.round((1 - clamped) * 100);
}

// agy exposes separate 5h / weekly quota buckets for Gemini models
// (`gemini-5h`, `gemini-weekly`) and third-party models (`3p-5h`, `3p-weekly`).
// Pick the bucket pair matching the active model, falling back to whichever
// pair is present.
function parseQuota(
  quota: any,
  model: any,
): { fiveHourPercent: number; sevenDayPercent: number } | null {
  if (!quota || typeof quota !== 'object') return null;
  const modelLabel = `${model?.id ?? ''} ${model?.display_name ?? ''}`;
  const isGemini = !modelLabel.trim() || /gemini/i.test(modelLabel);
  const prefixes = isGemini ? ['gemini', '3p'] : ['3p', 'gemini'];
  for (const prefix of prefixes) {
    const fiveHour = quotaUsedPercent(quota[`${prefix}-5h`]);
    const sevenDay = quotaUsedPercent(quota[`${prefix}-weekly`]);
    if (fiveHour !== null && sevenDay !== null) {
      return { fiveHourPercent: fiveHour, sevenDayPercent: sevenDay };
    }
  }
  return null;
}

function buildModeSegment(mode: string): string {
  if (!mode) return '';
  let fg = darkPurpleForeground;
  let bg = darkPurpleBackground;
  let icon = shieldIcon;
  if (mode === 'plan') {
    fg = orangeForeground;
    bg = orangeBackground;
    icon = clipboardIcon;
  } else if (mode === 'auto' || mode === 'always-proceed' || mode === 'turbo') {
    fg = redForeground;
    bg = redBackground;
    icon = playIcon;
  } else if (mode === 'accept-edits') {
    fg = cyanForeground;
    bg = cyanBackground;
    icon = editIcon;
  }
  return `${fg}${pillLeft}${bg}${darkForeground} ${icon} ${mode} ${reset}${fg}${pillRight}${reset}`;
}

function isStatuslineLauncher(command: string): boolean {
  return /^(?:(?:\/\S+\/)?env\s+)*(?:(?:\/\S+\/)?(?:sh|bash|zsh|dash)\s+-c\b|(?:\/\S+\/)?bun\s+run\b)/.test(
    command.trim(),
  );
}

// One `ps` pass gives our ancestor chain, the owning harness PID(s), and any
// running `agent-gossip` daemons. Because agy may invoke statusLine commands
// directly or via `sh -c`, walk past shell/`bun run` launcher wrappers and stop
// at the harness process so sibling terminal tabs never match each other's
// daemons through a shared terminal/multiplexer ancestor.
type ProcessContext = {
  ancestorPids: string[];
  harnessPids: string[];
  harnessPidSet: Set<string>;
  parentOf: Map<string, string>;
  daemonPids: string[];
};

function collectProcessContext(): ProcessContext {
  const parentOf = new Map<string, string>();
  const commandOf = new Map<string, string>();
  const daemonPids: string[] = [];
  try {
    const psOutput = Bun.spawnSync(['ps', '-axo', 'pid=,ppid=,command='], { stderr: 'ignore' })
      .stdout.toString();
    for (const line of psOutput.split('\n')) {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      const [, pid, ppid, command] = match;
      parentOf.set(pid, ppid);
      commandOf.set(pid, command);
      if (/(^|\/)agent-gossip\s/.test(command)) daemonPids.push(pid);
    }
  } catch {
    // Best-effort process discovery; fall back to direct parent only.
  }

  const ancestorPids: string[] = [];
  const ancestorPidSet = new Set<string>();
  let ancestor = String(process.ppid);
  for (let depth = 0; depth < 8 && ancestor && Number(ancestor) > 1; depth++) {
    if (ancestorPidSet.has(ancestor)) break;
    ancestorPids.push(ancestor);
    ancestorPidSet.add(ancestor);
    ancestor = parentOf.get(ancestor) ?? '';
  }

  const harnessPids: string[] = [];
  const harnessPidSet = new Set<string>();
  let current = String(process.ppid);
  for (let depth = 0; depth < 4 && current && Number(current) > 1; depth++) {
    if (harnessPidSet.has(current)) break;
    harnessPids.push(current);
    harnessPidSet.add(current);
    if (!isStatuslineLauncher(commandOf.get(current) ?? '')) break;
    current = parentOf.get(current) ?? '';
  }

  return { ancestorPids, harnessPids, harnessPidSet, parentOf, daemonPids };
}

// The agent-gossip runtime base is a fixed function of the uid alone (matches
// runtime_base() in agent-gossip's crates/agent-habilis-mesh/src/util/mod.rs),
// so this render process computes the same path as the daemon regardless of
// environment.
const gossipRuntimeBase = `/tmp/agent-gossip-${process.getuid?.() ?? ''}`;

// `agent-gossip session-file --session-pid <pid>` names the per-session state
// file `<pid>-<start>.json` (previously `<pid>.json`). Match both forms and, if
// a reused PID ever left a stale sibling behind, prefer the freshest update.
function readSessionGossipState(pid: string): any | null {
  const sessionsDir = `${gossipRuntimeBase}/sessions`;
  let entries: string[];
  try {
    entries = fs.readdirSync(sessionsDir);
  } catch {
    return null;
  }
  const prefix = `${pid}-`;
  const legacyName = `${pid}.json`;
  let best: any | null = null;
  let bestUpdated = -1;
  for (const entry of entries) {
    if (entry !== legacyName) {
      if (!entry.startsWith(prefix) || !entry.endsWith('.json')) continue;
      const startPart = entry.slice(prefix.length, -5);
      if (!/^\d+$/.test(startPart)) continue;
    }
    const candidate = readJsonFile(`${sessionsDir}/${entry}`);
    if (!candidate) continue;
    const updated = Number(candidate.last_updated ?? 0);
    if (updated > bestUpdated) {
      best = candidate;
      bestUpdated = updated;
    }
  }
  return best;
}

// Locate this session's gossip state: prefer the per-session file written when
// launched with `--state-file .../sessions/<pid>-<start>.json` (or legacy
// `<pid>.json`) for our owning harness PID, then fall back to locating a
// default `<nick>.state.json` via a descendant `agent-gossip` daemon's open
// files (`lsof`).
function findGossipState(ctx: ProcessContext): any | null {
  try {
    for (const pid of ctx.harnessPids) {
      const state = readSessionGossipState(pid);
      if (state) return state;
    }

    let daemonPid = '';
    for (const candidate of ctx.daemonPids) {
      let daemonAncestor = candidate;
      for (let depth = 0; depth < 4 && daemonAncestor; depth++) {
        daemonAncestor = ctx.parentOf.get(daemonAncestor) ?? '';
        if (ctx.harnessPidSet.has(daemonAncestor)) {
          daemonPid = candidate;
          break;
        }
      }
      if (daemonPid) break;
    }
    if (!daemonPid) return null;

    // `lsof -Fn` prints each open name on an `n…` line; normalize macOS's
    // `/private/tmp` alias to `/tmp`, then derive the state file from the
    // directory + `<nick>` stem.
    const lsofOutput = Bun.spawnSync(['lsof', '-p', daemonPid, '-Fn'], { stderr: 'ignore' })
      .stdout.toString();
    const stateSiblingPattern = new RegExp(
      `^(${gossipRuntimeBase}/[^/]+)/(.+)\\.(?:ipc\\.sock|tracing\\.log)$`,
    );
    for (const line of lsofOutput.split('\n')) {
      if (!line.startsWith('n')) continue;
      const name = line.slice(1).replace(/^\/private\/tmp\//, '/tmp/');
      const match = name.match(stateSiblingPattern);
      if (match) return readJsonFile(`${match[1]}/${match[2]}.state.json`);
    }
    return null;
  } catch {
    return null;
  }
}

// Locate an agent-graph node state file across our ancestor chain.
function findNodeState(ctx: ProcessContext): { state: any; ownerPid: string } | null {
  for (const pid of ctx.ancestorPids) {
    const state = readJsonFile(`/tmp/agent-graph/${pid}.json`);
    if (state) return { state, ownerPid: pid };
  }
  return null;
}

// The gossip meta document holds the node of every peer; the per-pid state file
// holds only this agent's own. `agent-gossip meta get` is a process spawn, so
// cache the result briefly on disk.
const GRAPH_COUNT_TTL_SECONDS = 2;
const STATUSLINE_CACHE_DIRECTORY = '/tmp/statusline-cache';
type GraphCounts = { nodePosition: number; nodeCount: number; graphCount: number };
function readGraphCounts(
  gossipId: string,
  nickname: string,
  ownerPid: string,
): GraphCounts | null {
  const cacheDirectory = STATUSLINE_CACHE_DIRECTORY;
  const cacheFile = `${cacheDirectory}/graph-${ownerPid}.json`;
  try {
    const cacheAgeSeconds = (Date.now() - fs.statSync(cacheFile).mtimeMs) / 1000;
    if (cacheAgeSeconds < GRAPH_COUNT_TTL_SECONDS) return readJsonFile(cacheFile);
  } catch {
    // No usable cache; fall through to a fresh read.
  }

  let counts: GraphCounts | null = null;
  try {
    const result = Bun.spawnSync(
      ['agent-gossip', 'meta', 'get', '--gossip', gossipId, '--nickname', nickname],
      { stderr: 'ignore' },
    );
    const meta = JSON.parse(result.stdout.toString());
    const peers: Record<string, any> = meta?.document?.peers ?? {};
    const absent = new Set<string>(meta?.absent ?? []);
    const own = peers[nickname];
    if (own?.instance && own?.hash && own?.node) {
      const joinedAt = (peer: any) => Number(peer.joined_at ?? Infinity);
      const ownJoinedAt = joinedAt(own);
      let nodePosition = 1;
      let nodeCount = 0;
      let graphCount = 0;
      for (const [peerNickname, peer] of Object.entries<any>(peers)) {
        if (absent.has(peerNickname) || !peer?.node) continue;
        if (peer.instance !== own.instance || peer.hash !== own.hash) continue;
        graphCount++;
        if (peer.node !== own.node) continue;
        nodeCount++;
        const peerJoinedAt = joinedAt(peer);
        if (
          peerJoinedAt < ownJoinedAt ||
          (peerJoinedAt === ownJoinedAt && peerNickname < nickname)
        ) {
          nodePosition++;
        }
      }
      counts = { nodePosition, nodeCount, graphCount };
    }
  } catch {
    // No usable meta (command missing or failed); render without counts.
  }

  try {
    fs.mkdirSync(cacheDirectory, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(counts));
  } catch {
    // Best-effort cache write; never let it break the statusline.
  }
  return counts;
}

const ansiEscapePattern = /\x1b\[[0-9;]*m/g;
const stripAnsi = (text: string): string => text.replace(ansiEscapePattern, '');
const printableWidth = (text: string): number => Array.from(stripAnsi(text)).length;

// ── Input ────────────────────────────────────────────────────────────
let session: any = {};
try {
  session = JSON.parse(await Bun.stdin.text());
} catch {
  session = {};
}

const { modelName, effortLevel } = parseModelAndEffort(session?.model);
const currentMode = parseMode(session);
const quotaUsage = parseQuota(session?.quota, session?.model);
const contextPercent = Math.trunc(Number(session?.context_window?.used_percentage ?? 0));
const workspaceDirectory = String(session?.workspace?.current_dir ?? session?.cwd ?? '...');
const currentDirectory = contractDirectory(workspaceDirectory);

const subagentCount = Array.isArray(session?.subagents)
  ? session.subagents.length
  : Math.max(0, Math.trunc(Number(session?.subagents ?? 0)));
const rawTasks = session?.task_count ?? session?.background_tasks;
const backgroundTaskCount = Array.isArray(rawTasks)
  ? rawTasks.length
  : Math.max(0, Math.trunc(Number(rawTasks ?? 0)));

const processContext = collectProcessContext();

// ── Segment: mode (only when present in payload) ─────────────────────
const modeSegment = buildModeSegment(currentMode);

// ── Segment: model + context usage (always shown) ────────────────────
const modelSegment = `${tealForeground}${pillLeft}${tealBackground}${darkForeground} ${brainIcon} ${modelName} ${reset}${tealForeground}${darkTealBackground}${pillRight}${reset}${darkTealBackground}${darkForeground} ${memoryIcon} ${contextPercent}% ${reset}${darkTealForeground}${pillRight}${reset}`;

// ── Segment: effort level (only when present) ────────────────────────
const effortSegment = effortLevel
  ? `${orangeForeground}${pillLeft}${orangeBackground}${darkForeground} ${boltIcon} ${effortLevel} ${reset}${orangeForeground}${pillRight}${reset}`
  : '';

// ── Segment: working directory ───────────────────────────────────────
const directorySegment = `${blueForeground}${pillLeft}${blueBackground}${darkForeground} ${directoryIcon} ${currentDirectory} ${reset}${blueForeground}${pillRight}${reset}`;

// ── Segment: quota / rate limits (5h & 7d, matching claude-statusline) ──
const rateSegment = quotaUsage
  ? `${purpleForeground}${pillLeft}${purpleBackground}${darkForeground} ${gaugeIcon} 5h ${quotaUsage.fiveHourPercent}% ${reset}${purpleForeground}${darkPurpleBackground}${pillRight}${reset}${darkPurpleBackground}${darkForeground} ${gaugeLowIcon} 7d ${quotaUsage.sevenDayPercent}% ${reset}${darkPurpleForeground}${pillRight}${reset}`
  : '';

// ── Segment: git branch (only inside a repo) ─────────────────────────
// Prefer `vcs.branch` from agy's payload to avoid spawning git on every
// render; fall back to probing git in the session workspace when absent.
let gitSegment = '';
const payloadBranch = typeof session?.vcs?.branch === 'string' ? session.vcs.branch.trim() : '';
if (payloadBranch) {
  gitSegment = `${greenForeground}${pillLeft}${greenBackground}${darkForeground} ${branchIcon} ${payloadBranch} ${reset}${greenForeground}${pillRight}${reset}`;
} else if (workspaceDirectory && workspaceDirectory !== '...') {
  try {
    const repoProbe = Bun.spawnSync(['git', 'rev-parse', '--git-dir'], {
      cwd: workspaceDirectory,
      stdout: 'ignore',
      stderr: 'ignore',
    });
    if (repoProbe.exitCode === 0) {
      const branchResult = Bun.spawnSync(['git', 'branch', '--show-current'], {
        cwd: workspaceDirectory,
        stderr: 'ignore',
      });
      const branchName = branchResult.stdout.toString().trim();
      if (branchName) {
        gitSegment = `${greenForeground}${pillLeft}${greenBackground}${darkForeground} ${branchIcon} ${branchName} ${reset}${greenForeground}${pillRight}${reset}`;
      }
    }
  } catch {
    gitSegment = '';
  }
}

// ── Segment: subagents (only when active) ────────────────────────────
const subagentsSegment =
  subagentCount > 0
    ? `${cyanForeground}${pillLeft}${cyanBackground}${darkForeground} ${peopleIcon} ${subagentCount} ${reset}${cyanForeground}${pillRight}${reset}`
    : '';

// ── Segment: background tasks (only when active) ─────────────────────
const tasksSegment =
  backgroundTaskCount > 0
    ? `${yellowForeground}${pillLeft}${yellowBackground}${darkForeground} ${taskIcon} ${backgroundTaskCount} ${reset}${yellowForeground}${pillRight}${reset}`
    : '';

// ── Segment: gossip membership ───────────────────────────────────────
// The agent-gossip daemon refreshes last_updated every ~10s even when
// membership is unchanged, so a fresh timestamp doubles as a liveness signal;
// the staleness window is ~3x that cadence. `ready` is false until the daemon's
// event loop is serving IPC.
const GOSSIP_STALENESS_SECONDS = 30;
let gossipSegment = '';
const gossipState = findGossipState(processContext);
if (gossipState) {
  const gossipNickname = String(gossipState.nickname ?? '');
  const gossipName = String(gossipState.name ?? '');
  const gossipPeerCount = Number(gossipState.peer_count ?? gossipState.participant_count ?? 0);
  const gossipLastUpdated = Number(gossipState.last_updated ?? 0);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const gossipIsAlive =
    gossipLastUpdated > 0 && nowSeconds - gossipLastUpdated < GOSSIP_STALENESS_SECONDS;
  if (gossipNickname && gossipName && gossipIsAlive && gossipState.ready !== false) {
    gossipSegment = `${yellowForeground}${pillLeft}${yellowBackground}${darkForeground} ${robotIcon} <${gossipNickname}> ${reset}${yellowForeground}${darkYellowBackground}${pillRight}${reset}${darkYellowBackground}${darkForeground} ${chatIcon} #${gossipName} ${gossipPeerCount} ${reset}${darkYellowForeground}${pillRight}${reset}`;
  }
}

// ── Segment: role (agent-graph) ──────────────────────────────────────
// Written by `agent-graph node up <graph>/<node> --pid $PPID`.
let roleSegment = '';
const nodeEntry = findNodeState(processContext);
const nodeState = nodeEntry?.state;
const currentNode = String(nodeState?.node ?? '');
if (currentNode && nodeEntry) {
  const nodeIcon = String(nodeState?.node_icon ?? roleIcon);
  const graphNickname = String(gossipState?.nickname ?? '');
  const graphGossipId = String(gossipState?.gossip ?? '');
  const graphCounts =
    graphNickname && graphGossipId
      ? readGraphCounts(graphGossipId, graphNickname, nodeEntry.ownerPid)
      : null;
  const nodeCountSuffix =
    graphCounts && graphCounts.nodeCount > 1
      ? ` ${graphCounts.nodePosition}/${graphCounts.nodeCount}`
      : '';
  const graphCountSuffix = graphCounts ? ` ${graphCounts.graphCount}` : '';
  const nodePill = `${pinkForeground}${pillLeft}${pinkBackground}${darkForeground} ${nodeIcon} ${currentNode}${nodeCountSuffix} ${reset}`;
  // `graph` is the template, `name` the running instance. A standalone node has
  // a `name` but no `graph`, so it gets no graph pill.
  const instanceName = nodeState?.graph ? String(nodeState.name ?? '') : '';
  if (instanceName) {
    const graphIcon = String(nodeState?.graph_icon ?? roleIcon);
    roleSegment = `${nodePill}${pinkForeground}${darkPinkBackground}${pillRight}${reset}${darkPinkBackground}${darkForeground} ${graphIcon} ${instanceName}${graphCountSuffix} ${reset}${darkPinkForeground}${pillRight}${reset}`;
  } else {
    roleSegment = `${nodePill}${pinkForeground}${pillRight}${reset}`;
  }
}

// ── Terminal width ───────────────────────────────────────────────────
// Prefer STATUSLINE_DEBUG_COLS for deterministic tests, then agy's
// `terminal_width` payload field, then $COLUMNS, then walk up the ancestor
// process tree to read the owning tty's width via `stty size`.
const PROCESS_TREE_DEPTH = 6;
const FALLBACK_COLUMNS = 120;
const GUTTER_COLUMNS = 4;

let columns = 0;
let columnsSource = 'fallback';
let columnsTty = '';

const debugCols = Number(process.env.STATUSLINE_DEBUG_COLS);
const payloadCols = Number(session?.terminal_width);
const envCols = Number(process.env.COLUMNS);

if (Number.isFinite(debugCols) && debugCols > 0) {
  columns = debugCols;
  columnsSource = 'env';
} else if (Number.isFinite(payloadCols) && payloadCols > 0) {
  columns = payloadCols;
  columnsSource = 'payload';
} else if (Number.isFinite(envCols) && envCols > 0) {
  columns = envCols;
  columnsSource = 'columns_env';
} else {
  let ancestorPid = String(process.ppid);
  for (let depth = 0; depth < PROCESS_TREE_DEPTH; depth++) {
    const ttyName = readProcessField('tty', ancestorPid);
    if (ttyName && ttyName !== '?' && ttyName !== '??' && fs.existsSync(`/dev/${ttyName}`)) {
      try {
        const sttyResult = Bun.spawnSync(['sh', '-c', `stty size < /dev/${ttyName} 2>/dev/null`], {
          stderr: 'ignore',
        });
        const reportedColumns = Number(sttyResult.stdout.toString().trim().split(/\s+/)[1]);
        if (Number.isFinite(reportedColumns) && reportedColumns > 0) {
          columns = reportedColumns;
          columnsSource = 'tty';
          columnsTty = `/dev/${ttyName}`;
          break;
        }
      } catch {
        // Fall through to the parent process.
      }
    }
    ancestorPid = readProcessField('ppid', ancestorPid);
    if (!ancestorPid || Number(ancestorPid) <= 1) break;
  }
}

let availableColumns = columns > 0 ? columns : FALLBACK_COLUMNS;
availableColumns = Math.max(availableColumns - GUTTER_COLUMNS, 0);

// ── Render: fit segments to the available width ──────────────────────
// Segments are appended greedily left to right and dropped once the next one
// would overflow, so a partial pill is never rendered.
const segments = [
  { name: 'mode', value: modeSegment },
  { name: 'model', value: modelSegment },
  { name: 'effort', value: effortSegment },
  { name: 'dir', value: directorySegment },
  { name: 'rate', value: rateSegment },
  { name: 'git', value: gitSegment },
  { name: 'subagents', value: subagentsSegment },
  { name: 'tasks', value: tasksSegment },
  { name: 'role', value: roleSegment },
  { name: 'gossip', value: gossipSegment },
];

// Promote the gossip pill, then the role pill, so role reads first and gossip
// reads right after it.
function promoteSegment(name: string): void {
  const index = segments.findIndex((s) => s.name === name);
  segments.unshift(segments.splice(index, 1)[0]);
}
if (gossipSegment) promoteSegment('gossip');
if (roleSegment) promoteSegment('role');

const segmentNames = segments.map((s) => s.name);
const segmentValues = segments.map((s) => s.value);
const segmentWidths = segmentValues.map(printableWidth);
const segmentStripped = segmentValues.map(stripAnsi);

let renderedLine = '';
let usedWidth = 0;
const includedSegments: string[] = [];
const droppedSegments: string[] = [];
const SEPARATOR_WIDTH = 1;

for (let index = 0; index < segmentValues.length; index++) {
  const segment = segmentValues[index];
  if (!segment) continue;
  const segmentWidth = segmentWidths[index];
  const nextWidth =
    includedSegments.length === 0 ? segmentWidth : usedWidth + SEPARATOR_WIDTH + segmentWidth;
  if (nextWidth <= availableColumns) {
    renderedLine = includedSegments.length === 0 ? segment : `${renderedLine} ${segment}`;
    usedWidth = nextWidth;
    includedSegments.push(segmentNames[index]);
  } else {
    droppedSegments.push(segmentNames[index]);
    break;
  }
}

console.log(renderedLine);

// ── Diagnostic logging (gated behind STATUSLINE_DEBUG) ───────────────
// One JSON record per render, for investigating width / column mismatches.
if (process.env.STATUSLINE_DEBUG) {
  const debugLogPath = process.env.STATUSLINE_DEBUG_LOG ?? '/tmp/statusline-debug.log';
  const record = {
    ts: Date.now(),
    cols: availableColumns,
    cols_source: columnsSource,
    cols_tty: columnsTty === '' ? null : columnsTty,
    total: usedWidth,
    included: includedSegments,
    dropped: droppedSegments,
    payload_keys: Object.keys(session ?? {}),
    segs: segmentNames.map((name, index) => ({
      name,
      width: segmentWidths[index],
      rendered: segmentStripped[index],
    })),
  };
  try {
    fs.appendFileSync(debugLogPath, `${JSON.stringify(record)}\n`);
  } catch {
    // Best-effort logging; never let it break the statusline.
  }
}
