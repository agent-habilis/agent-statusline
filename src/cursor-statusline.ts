#!/usr/bin/env bun
// A powerline-style statusline for Cursor Agent CLI, run as a single Bun
// process. Registered via the `statusLine` key in ~/.cursor/cli-config.json;
// cursor-agent pipes a Claude-Code-compatible session JSON to stdin and
// renders this script's stdout (ANSI colors included) in the composer bar.

import * as fs from 'node:fs';

const HOME_DIRECTORY = process.env.HOME ?? '';

// ── Powerline glyphs ─────────────────────────────────────────────────
const pillLeft = '\u{e0b6}';
const pillRight = '\u{e0b4}';

// ── Colors ───────────────────────────────────────────────────────────
const darkForeground = '\x1b[38;2;26;27;38m';
const reset = '\x1b[0m';

const yellowBackground = '\x1b[48;2;224;175;104m';
const yellowForeground = '\x1b[38;2;224;175;104m';
const darkYellowBackground = '\x1b[48;2;178;140;83m';
const darkYellowForeground = '\x1b[38;2;178;140;83m';
const blueBackground = '\x1b[48;2;118;159;240m';
const blueForeground = '\x1b[38;2;118;159;240m';
const purpleBackground = '\x1b[48;2;187;154;247m';
const purpleForeground = '\x1b[38;2;187;154;247m';
const darkPurpleBackground = '\x1b[48;2;157;124;216m';
const darkPurpleForeground = '\x1b[38;2;157;124;216m';
const greenBackground = '\x1b[48;2;158;206;106m';
const greenForeground = '\x1b[38;2;158;206;106m';
const tealBackground = '\x1b[48;2;115;218;202m';
const tealForeground = '\x1b[38;2;115;218;202m';
const darkTealBackground = '\x1b[48;2;82;170;156m';
const darkTealForeground = '\x1b[38;2;82;170;156m';

// ── Nerd Font icons ──────────────────────────────────────────────────
const brainIcon = '\u{f01a7}';
const memoryIcon = '\u{f035b}';
const directoryIcon = '\u{f0256}';
const branchIcon = '\u{f062c}';
const chatIcon = '\u{f0ede}';
const laptopIcon = '\u{f0322}';
const desktopIcon = '\u{f01c4}';
const towerIcon = '\u{f01c5}';
const serverIcon = '\u{f048b}';
const miniIcon = '\u{f099f}';
const unknownComputerIcon = '\u{f0379}';
const networkIcon = '\u{f0317}';
const internetIcon = '\u{f01e7}';
const robotIcon = '\u{f167a}';

// ── Helpers ──────────────────────────────────────────────────────────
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

// The room's icon tells its visibility; a local room shows the kind of this
// computer. The daemon writes both fields to the state file.
function roomIcon(state: any): string {
  switch (state.visibility) {
    case 'network':
      return networkIcon;
    case 'internet':
      return internetIcon;
    case 'local':
      break;
    default:
      return chatIcon;
  }
  switch (state.computer) {
    case 'laptop':
      return laptopIcon;
    case 'desktop':
      return desktopIcon;
    case 'tower':
      return towerIcon;
    case 'server':
      return serverIcon;
    case 'mini':
      return miniIcon;
    default:
      return unknownComputerIcon;
  }
}

function readJsonFile(path: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

// The agent-gossip runtime base is a fixed function of the uid alone (matches
// runtime_base() in agent-gossip's crates/agent-habilis-mesh/src/util/mod.rs),
// so this render process computes the same path as the daemon regardless of
// environment.
const gossipRuntimeBase = `/tmp/agent-gossip-${process.getuid?.() ?? ''}`;

function isStatuslineLauncher(command: string): boolean {
  return /^(?:(?:\/\S+\/)?env\s+)*(?:(?:\/\S+\/)?(?:sh|bash|zsh|dash)\s+-c\b|(?:\/\S+\/)?bun\s+run\b)/.test(
    command.trim(),
  );
}

// Read every registered daemon's state file through the daemon registry: each daemon
// has a record, `<gossipRuntimeBase>/locks/<gossip_prefix>-<nick>.lock`, whose
// first line is one JSON object naming its state file, wherever its launcher
// put it. Only state files that record an owner (`owner_pid`, the agent session
// the daemon was started for) are returned. File reads only: no spawns.
function readOwnedGossipStates(): any[] {
  const locksDir = `${gossipRuntimeBase}/locks`;
  let locks: string[];
  try {
    locks = fs.readdirSync(locksDir).filter((entry) => entry.endsWith('.lock'));
  } catch {
    return [];
  }
  const states: any[] = [];
  for (const lock of locks) {
    let record: any;
    try {
      record = JSON.parse(fs.readFileSync(`${locksDir}/${lock}`, 'utf8').trim().split('\n')[0] ?? '');
    } catch {
      continue;
    }
    if (typeof record?.state_file !== 'string') continue;
    const state = readJsonFile(record.state_file);
    if (state && state.owner_pid !== undefined && state.owner_pid !== null) states.push(state);
  }
  return states;
}

// Of the states owned by one of `ownerPids`, the freshest (two gossips, or a
// record of a dead daemon not swept yet, can both match).
function freshestOwnedBy(states: any[], ownerPids: Set<string>): any | null {
  let best: any | null = null;
  let bestUpdated = -1;
  for (const state of states) {
    if (!ownerPids.has(String(state.owner_pid))) continue;
    const updated = Number(state.last_updated ?? 0);
    if (updated > bestUpdated) {
      best = state;
      bestUpdated = updated;
    }
  }
  return best;
}

// Locate this session's gossip state: the registry state file whose
// `owner_pid` is our cursor-agent process. Don't assume process.ppid is always
// cursor-agent: it may spawn this script directly or through `sh -c`. Try
// process.ppid first without spawning `ps`; only if no state matches, walk past
// launcher wrappers and stop at the owning cursor-agent process, so sibling
// terminal tabs never match each other's daemons through a shared
// terminal/multiplexer ancestor.
function findGossipState(): any | null {
  try {
    const states = readOwnedGossipStates();
    if (states.length === 0) return null;
    const directState = freshestOwnedBy(states, new Set([String(process.ppid)]));
    if (directState) return directState;

    const psOutput = Bun.spawnSync(['ps', '-axo', 'pid=,ppid=,command='], { stderr: 'ignore' })
      .stdout.toString();
    const parentOf = new Map<string, string>();
    const commandOf = new Map<string, string>();
    for (const line of psOutput.split('\n')) {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      const [, pid, ppid, command] = match;
      parentOf.set(pid, ppid);
      commandOf.set(pid, command);
    }

    const harnessPidSet = new Set<string>();
    let current = String(process.ppid);
    for (let depth = 0; depth < 4 && current && Number(current) > 1; depth++) {
      if (harnessPidSet.has(current)) break;
      harnessPidSet.add(current);
      if (!isStatuslineLauncher(commandOf.get(current) ?? '')) break;
      current = parentOf.get(current) ?? '';
    }
    return freshestOwnedBy(states, harnessPidSet);
  } catch {
    return null;
  }
}

// Humanized token counts so the pill stays narrow: 999, 12k, 1.2M.
function formatTokens(count: number): string {
  if (!(count > 0)) return '0';
  if (count < 1000) return String(count);
  for (const [unit, size] of [['M', 1_000_000], ['k', 1_000]] as const) {
    if (count >= size) {
      const scaled = count / size;
      return `${scaled < 10 ? Math.trunc(scaled * 10) / 10 : Math.trunc(scaled)}${unit}`;
    }
  }
  return String(count);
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

// Show the bare model name: `display_name` comes parameterized ("Cursor Grok
// 4.5 High Fast"); drop the `param_summary` suffix when it matches, then any
// leftover trailing parameter labels (effort, fast, thinking, context size).
let modelName = String(session?.model?.display_name ?? session?.model?.id ?? '...');
const paramSummary = String(session?.model?.param_summary ?? '');
if (paramSummary && modelName.endsWith(` ${paramSummary}`)) {
  modelName = modelName.slice(0, -(paramSummary.length + 1));
}
const parameterSuffixPattern = /\s+(?:High|Low|Medium|Fast|Thinking|Max|\d+(?:k|m))$/i;
while (parameterSuffixPattern.test(modelName)) {
  modelName = modelName.replace(parameterSuffixPattern, '');
}
const contextPercent = Math.trunc(Number(session?.context_window?.used_percentage ?? 0));
// Input is estimated by the CLI (used% × window size); output is actual.
const inputTokens = formatTokens(Number(session?.context_window?.total_input_tokens ?? 0));
const outputTokens = formatTokens(Number(session?.context_window?.total_output_tokens ?? 0));
const workspaceDirectory = String(session?.workspace?.current_dir ?? '...');
const currentDirectory = contractDirectory(workspaceDirectory);

// ── Segment: model + context usage (always shown) ────────────────────
const modelSegment = `${tealForeground}${pillLeft}${tealBackground}${darkForeground} ${brainIcon} ${modelName} ${reset}${tealForeground}${darkTealBackground}${pillRight}${reset}${darkTealBackground}${darkForeground} ${memoryIcon} ${contextPercent}% ${reset}${darkTealForeground}${pillRight}${reset}`;

// ── Segment: session tokens ──────────────────────────────────────────
// pi-statusline's session pill: input on the light shade, output on the dark.
const tokensSegment = `${purpleForeground}${pillLeft}${purpleBackground}${darkForeground} ▽ ${inputTokens} ${reset}${purpleForeground}${darkPurpleBackground}${pillRight}${reset}${darkPurpleBackground}${darkForeground} △ ${outputTokens} ${reset}${darkPurpleForeground}${pillRight}${reset}`;

// ── Segment: working directory ───────────────────────────────────────
const directorySegment = `${blueForeground}${pillLeft}${blueBackground}${darkForeground} ${directoryIcon} ${currentDirectory} ${reset}${blueForeground}${pillRight}${reset}`;

// ── Segment: git branch (only inside a repo) ─────────────────────────
// Run git in the session's workspace, not this script's cwd, so the branch
// tracks the directory cursor-agent is working in.
let gitSegment = '';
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
    gitSegment = `${greenForeground}${pillLeft}${greenBackground}${darkForeground} ${branchIcon} ${branchName} ${reset}${greenForeground}${pillRight}${reset}`;
  }
} catch {
  gitSegment = '';
}

// ── Segment: gossip membership ───────────────────────────────────────
// The agent-gossip daemon is the sole writer of its state file and refreshes
// last_updated every ~10s even when membership is unchanged, so a fresh
// timestamp doubles as a liveness signal; the staleness window is ~3x that
// cadence. `ready` is false until the daemon's event loop is serving IPC.
const GOSSIP_STALENESS_SECONDS = 30;
let gossipSegment = '';
const gossipState = findGossipState();
if (gossipState) {
  const gossipNickname = String(gossipState.nickname ?? '');
  const gossipName = String(gossipState.name ?? '');
  // The daemon renamed `participant_count` to `peer_count`; keep the old
  // name as a fallback for daemons still on the previous binary.
  const gossipPeerCount = Number(gossipState.peer_count ?? gossipState.participant_count ?? 0);
  const gossipLastUpdated = Number(gossipState.last_updated ?? 0);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const gossipIsAlive =
    gossipLastUpdated > 0 && nowSeconds - gossipLastUpdated < GOSSIP_STALENESS_SECONDS;
  if (gossipNickname && gossipName && gossipIsAlive && gossipState.ready !== false) {
    gossipSegment = `${yellowForeground}${pillLeft}${yellowBackground}${darkForeground} ${robotIcon} <${gossipNickname}> ${reset}${yellowForeground}${darkYellowBackground}${pillRight}${reset}${darkYellowBackground}${darkForeground} ${roomIcon(gossipState)} #${gossipName} ${gossipPeerCount} ${reset}${darkYellowForeground}${pillRight}${reset}`;
  }
}

// ── Render: fit segments to the available width ──────────────────────
// The first segment is always shown; the rest are appended greedily
// and dropped once the next one would overflow. cursor-agent reports the
// rendering width directly via render_width_chars.
const FALLBACK_COLUMNS = 120;
let availableColumns = Number(session?.render_width_chars);
if (!(availableColumns > 0)) availableColumns = FALLBACK_COLUMNS;

// In a gossip session, the gossip pill takes the leftmost slot.
const segments = gossipSegment
  ? [gossipSegment, modelSegment, tokensSegment, directorySegment, gitSegment]
  : [modelSegment, tokensSegment, directorySegment, gitSegment];
let renderedLine = segments[0];
let usedWidth = printableWidth(segments[0]);
const SEPARATOR_WIDTH = 1;
for (let index = 1; index < segments.length; index++) {
  const segment = segments[index];
  if (!segment) continue;
  const segmentWidth = printableWidth(segment);
  if (usedWidth + SEPARATOR_WIDTH + segmentWidth <= availableColumns) {
    renderedLine = `${renderedLine} ${segment}`;
    usedWidth += SEPARATOR_WIDTH + segmentWidth;
  } else {
    break;
  }
}

console.log(renderedLine);
