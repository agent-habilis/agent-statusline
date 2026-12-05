#!/usr/bin/env bun
// A powerline-style statusline for Claude Code, run as a single Bun process.
// Claude Code pipes the session JSON to stdin and renders this script's
// stdout (ANSI colors included) as the status line.

import * as fs from 'node:fs';

const HOME_DIRECTORY = process.env.HOME ?? '';

// Mirrors $PPID: the Claude Code process that spawned this script. The gossip,
// role, and room state files are keyed by it, so it must match the value those
// integrations recorded.
const claudeProcessId = String(process.ppid);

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
const darkCyanBackground = '\x1b[48;2;60;158;180m';
const darkCyanForeground = '\x1b[38;2;60;158;180m';
const pinkBackground = '\x1b[48;2;243;139;168m';
const pinkForeground = '\x1b[38;2;243;139;168m';
const darkPinkBackground = '\x1b[48;2;194;111;134m';
const darkPinkForeground = '\x1b[38;2;194;111;134m';

// ── Nerd Font icons ──────────────────────────────────────────────────
const brainIcon = '\u{f01a7}';
const memoryIcon = '\u{f035b}';
const directoryIcon = '\u{f0256}';
const branchIcon = '\u{f062c}';
const gaugeIcon = '\u{f029a}';
const gaugeLowIcon = '\u{f0298}';
const chatIcon = '\u{f0ede}';
const robotIcon = '\u{f167a}';
const peopleIcon = '\u{f0849}';
const roleIcon = '\u{f05b5}';
const accountIcon = '\u{f0004}';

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

// The agent-gossip runtime base is a fixed function of the uid alone (matches
// runtime_base() in agent-gossip's crates/agent-habilis-mesh/src/util/mod.rs),
// so this render process computes the same path as the daemon regardless of
// environment.
const gossipRuntimeBase = `/tmp/agent-gossip-${process.getuid?.() ?? ''}`;

// Read this session's gossip state file by our PID. Two folders hold one:
// - `sessions/`: `agent-gossip session-file --session-pid <pid>` (the /gossip:*
//   skills) names it `<pid>-<start>.json` (previously `<pid>.json`).
// - `mcp-sessions/`: the gossip MCP plugin names it
//   `p<pid>_<start>-m<mcpPid>_<start>-<uuid>.json` (older form
//   `p<pid>-<uuid>.json`). That daemon is detached (ppid 1), so the
//   process-tree fallback can't find it; the filename is the only key.
// Across all matches (a reused PID's stale sibling, or both a CLI and an MCP
// gossip), prefer the freshest update. Directory reads only: no spawns.
function readSessionGossipState(pid: string): any | null {
  let best: any | null = null;
  let bestUpdated = -1;
  const consider = (path: string) => {
    const candidate = readJsonFile(path);
    if (!candidate) return;
    if (candidate.owner_pid !== undefined && String(candidate.owner_pid) !== pid) return;
    const updated = Number(candidate.last_updated ?? 0);
    if (updated > bestUpdated) {
      best = candidate;
      bestUpdated = updated;
    }
  };

  const sessionsDir = `${gossipRuntimeBase}/sessions`;
  try {
    const prefix = `${pid}-`;
    const legacyName = `${pid}.json`;
    for (const entry of fs.readdirSync(sessionsDir)) {
      if (entry !== legacyName) {
        if (!entry.startsWith(prefix) || !entry.endsWith('.json')) continue;
        if (!/^\d+$/.test(entry.slice(prefix.length, -5))) continue;
      }
      consider(`${sessionsDir}/${entry}`);
    }
  } catch {}

  const mcpDir = `${gossipRuntimeBase}/mcp-sessions`;
  try {
    // The delimiter after the pid keeps `p39` from matching `p3929_…`.
    const prefixes = [`p${pid}_`, `p${pid}-`];
    for (const entry of fs.readdirSync(mcpDir)) {
      if (!entry.endsWith('.json')) continue;
      if (!prefixes.some((p) => entry.startsWith(p))) continue;
      consider(`${mcpDir}/${entry}`);
    }
  } catch {}

  return best;
}

// Locate the gossip state file the daemon launched without `--state-file`
// writes by default: `<gossipRuntimeBase>/<gossip_prefix>/<nick>.state.json`.
// The filename is keyed by session+nick, not by PID, so find THIS session's
// file via the daemon process: the `agent-gossip` daemon is a descendant of the
// Claude Code process and holds its socket + tracing log open beside the state
// file in that same per-session directory (`<nick>.ipc.sock` /
// `<nick>.tracing.log`). Find the daemon under our process tree, read an open
// name off `lsof`, and swap the extension for `.state.json`. Best-effort:
// returns null if anything is missing or the session is not in a gossip
// session (and skips `lsof` entirely in that case).
function findGossipStatePath(processId: string): string | null {
  try {
    const psOutput = Bun.spawnSync(['ps', '-axo', 'pid=,ppid=,command='], { stderr: 'ignore' })
      .stdout.toString();
    const parentOf = new Map<string, string>();
    const daemonPids: string[] = [];
    for (const line of psOutput.split('\n')) {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (!match) continue;
      const [, pid, ppid, command] = match;
      parentOf.set(pid, ppid);
      if (/(^|\/)agent-gossip\s/.test(command)) daemonPids.push(pid);
    }

    // An `agent-gossip` daemon is ours if the Claude Code process is an
    // ancestor within a few hops (claude → zsh → agent-gossip). Walk each
    // candidate's parent chain up.
    let daemonPid = '';
    for (const candidate of daemonPids) {
      let ancestor = candidate;
      for (let depth = 0; depth < 4 && ancestor; depth++) {
        ancestor = parentOf.get(ancestor) ?? '';
        if (ancestor === processId) {
          daemonPid = candidate;
          break;
        }
      }
      if (daemonPid) break;
    }
    if (!daemonPid) return null;

    // The daemon holds its socket and tracing log open in the per-session
    // directory beside the state file, sharing the `<nick>` stem. `lsof -Fn`
    // prints each open name on an `n…` line; normalize macOS's `/private/tmp`
    // alias to `/tmp`, then derive the state file from the directory + stem.
    const lsofOutput = Bun.spawnSync(['lsof', '-p', daemonPid, '-Fn'], { stderr: 'ignore' })
      .stdout.toString();
    const stateSiblingPattern = new RegExp(
      `^(${gossipRuntimeBase}/[^/]+)/(.+)\\.(?:ipc\\.sock|tracing\\.log)$`,
    );
    for (const line of lsofOutput.split('\n')) {
      if (!line.startsWith('n')) continue;
      const name = line.slice(1).replace(/^\/private\/tmp\//, '/tmp/');
      const match = name.match(stateSiblingPattern);
      if (match) return `${match[1]}/${match[2]}.state.json`;
    }
    return null;
  } catch {
    return null;
  }
}

// Live member count for a /room room, via the plugin's public reader contract
// (plugins/room/AGENTS.md). `session-state.js --action list` applies the 90s
// heartbeat TTL, reaps stale entries, and counts self — none of which the
// filename layout exposes. That node spawn is ~50ms, far too slow for the many
// renders per second during streaming, so the result is cached per room+pid
// for ROOM_COUNT_TTL_SECONDS and the cache file is read on the hot path.
const ROOM_COUNT_TTL_SECONDS = 2;
const STATUSLINE_CACHE_DIRECTORY = '/tmp/statusline-cache';
const SESSION_STATE_SCRIPT =
  '/Users/caiogondim/Developer/upgrade/llm-context/plugins/room/src/session-state.js';
function readRoomMemberCount(roomName: string, roomRoot: string): number {
  const cacheDirectory = STATUSLINE_CACHE_DIRECTORY;
  const cacheFile = `${cacheDirectory}/room-${claudeProcessId}.count`;
  try {
    const cacheAgeSeconds = (Date.now() - fs.statSync(cacheFile).mtimeMs) / 1000;
    if (cacheAgeSeconds < ROOM_COUNT_TTL_SECONDS) {
      const cached = Number(fs.readFileSync(cacheFile, 'utf8').trim());
      if (Number.isFinite(cached)) return cached;
    }
  } catch {
    // No usable cache; fall through to a fresh count.
  }

  let memberCount = 0;
  try {
    const listResult = Bun.spawnSync(
      ['node', SESSION_STATE_SCRIPT, '--action', 'list', '--room', roomName, '--path', roomRoot],
      { stderr: 'ignore' },
    );
    // The CLI emits one JSON line per event; the peer roster is on the
    // `peers_listed` line.
    for (const line of listResult.stdout.toString().split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let event: any;
      try {
        event = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (event?.event === 'peers_listed' && Array.isArray(event.peers)) {
        memberCount = event.peers.length;
      }
    }
  } catch {
    memberCount = 0;
  }

  try {
    fs.mkdirSync(cacheDirectory, { recursive: true });
    fs.writeFileSync(cacheFile, String(memberCount));
  } catch {
    // Best-effort cache write; never let it break the statusline.
  }
  return memberCount;
}

// The gossip meta document holds the node of every peer; the per-pid state file
// holds only this agent's own. `agent-gossip meta get` is a process spawn, so
// the result is cached like the room count above.
type GraphCounts = { nodePosition: number; nodeCount: number; graphCount: number };
function readGraphCounts(gossipId: string, nickname: string): GraphCounts | null {
  const cacheDirectory = STATUSLINE_CACHE_DIRECTORY;
  const cacheFile = `${cacheDirectory}/graph-${claudeProcessId}.json`;
  try {
    const cacheAgeSeconds = (Date.now() - fs.statSync(cacheFile).mtimeMs) / 1000;
    if (cacheAgeSeconds < ROOM_COUNT_TTL_SECONDS) return readJsonFile(cacheFile);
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
      // The position is a rank, so it has no holes when a peer leaves. A
      // peer that has no `joined_at` (an older skill) sorts after the others.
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
        if (peerJoinedAt < ownJoinedAt || (peerJoinedAt === ownJoinedAt && peerNickname < nickname)) {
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

// With a custom endpoint (Bedrock, Vertex, a gateway), Claude Code can't map an
// opaque model id back to a friendly name, so `display_name` arrives as the raw
// ARN. The ANTHROPIC_DEFAULT_<TIER>_MODEL[_NAME] env pairs are the only place
// that mapping exists, so rebuild it here.
function resolveModelName(displayName: string, modelId: string): string {
  const bare = (text: string) => text.replace(/\[[12]m\]/gi, '').trim();
  // A resolved display name is short and human ("Opus 4.8"); anything carrying an
  // ARN or a provider-qualified id means resolution fell through to the raw id.
  if (!/^arn:/i.test(bare(displayName)) && !bare(displayName).includes('.')) return displayName;
  for (const tier of ['OPUS', 'SONNET', 'HAIKU', 'FABLE']) {
    const configured = process.env[`ANTHROPIC_DEFAULT_${tier}_MODEL`];
    const friendly = process.env[`ANTHROPIC_DEFAULT_${tier}_MODEL_NAME`];
    if (!configured || !friendly) continue;
    if (bare(configured) === bare(modelId) || bare(configured) === bare(displayName)) {
      return friendly;
    }
  }
  // Unmapped: an ARN's trailing resource id still beats showing the whole ARN.
  const stripped = bare(displayName);
  return /^arn:/i.test(stripped) ? stripped.split('/').pop() || stripped : stripped;
}

const rawModelName = String(session?.model?.display_name ?? '...');
const modelId = String(session?.model?.id ?? '');
const modelIs1M = /\[1m\]/i.test(rawModelName) || /\[1m\]/i.test(modelId);
const modelName =
  resolveModelName(rawModelName, modelId).replace(/ \([^)]*context\)/, '') +
  (modelIs1M ? ' 1M' : '');
const contextPercent = Math.trunc(Number(session?.context_window?.used_percentage ?? 0));
const workspaceDirectory = String(session?.workspace?.current_dir ?? '...');
const fiveHourRatePercent = Math.trunc(Number(session?.rate_limits?.five_hour?.used_percentage ?? 0));
const sevenDayRatePercent = Math.trunc(Number(session?.rate_limits?.seven_day?.used_percentage ?? 0));
const currentDirectory = contractDirectory(workspaceDirectory);

// ── Segment: model + context usage (always shown) ────────────────────
const modelSegment = `${tealForeground}${pillLeft}${tealBackground}${darkForeground} ${brainIcon} ${modelName} ${reset}${tealForeground}${darkTealBackground}${pillRight}${reset}${darkTealBackground}${darkForeground} ${memoryIcon} ${contextPercent}% ${reset}${darkTealForeground}${pillRight}${reset}`;

// ── Segment: working directory ───────────────────────────────────────
const directorySegment = `${blueForeground}${pillLeft}${blueBackground}${darkForeground} ${directoryIcon} ${currentDirectory} ${reset}${blueForeground}${pillRight}${reset}`;

// ── Segment: rate limits ─────────────────────────────────────────────
const rateSegment = `${purpleForeground}${pillLeft}${purpleBackground}${darkForeground} ${gaugeIcon} 5h ${fiveHourRatePercent}% ${reset}${purpleForeground}${darkPurpleBackground}${pillRight}${reset}${darkPurpleBackground}${darkForeground} ${gaugeLowIcon} 7d ${sevenDayRatePercent}% ${reset}${darkPurpleForeground}${pillRight}${reset}`;

// ── Segment: git branch (only inside a repo) ─────────────────────────
let gitSegment = '';
try {
  const repoProbe = Bun.spawnSync(['git', 'rev-parse', '--git-dir'], { stdout: 'ignore', stderr: 'ignore' });
  if (repoProbe.exitCode === 0) {
    const branchResult = Bun.spawnSync(['git', 'branch', '--show-current'], { stderr: 'ignore' });
    const branchName = branchResult.stdout.toString().trim();
    gitSegment = `${greenForeground}${pillLeft}${greenBackground}${darkForeground} ${branchIcon} ${branchName} ${reset}${greenForeground}${pillRight}${reset}`;
  }
} catch {
  gitSegment = '';
}

// ── Segment: gossip membership ───────────────────────────────────────
// The agent-gossip daemon is the sole writer of its state file; the /gossip-*
// skills only read it. The daemon refreshes last_updated every
// STATE_REFRESH_SECS (~10s) even when membership is unchanged, so a fresh
// timestamp doubles as a liveness signal. The staleness window below is kept
// at ~3x that cadence and is coupled to STATE_REFRESH_SECS in agent-gossip's
// crates/agent-habilis-mesh/src/util/tuning.rs.
//
// Three launch styles exist:
// - the /gossip:* skills start the daemon with `--state-file
//   .../sessions/<pid>-<start>.json` (previously `<pid>.json`);
// - the gossip MCP plugin starts it with `--state-file
//   .../mcp-sessions/p<pid>_<start>-m<mcpPid>_<start>-<uuid>.json`;
// - a daemon started without `--state-file` writes a default
//   `.../<gossip_prefix>/<nick>.state.json`.
// The first two are cheap to read by our own PPID (readSessionGossipState);
// only if neither matches, fall back to locating the default file via the
// daemon process (findGossipStatePath). `ready` is false until the daemon's event loop is
// serving IPC; a pre-`ready` (old-binary) file omits the field, so only an
// explicit false hides the pill.
const GOSSIP_STALENESS_SECONDS = 30;
let gossipSegment = '';
let gossipState = readSessionGossipState(claudeProcessId);
if (!gossipState) {
  const defaultPath = findGossipStatePath(claudeProcessId);
  if (defaultPath) gossipState = readJsonFile(defaultPath);
}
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
    gossipSegment = `${yellowForeground}${pillLeft}${yellowBackground}${darkForeground} ${robotIcon} <${gossipNickname}> ${reset}${yellowForeground}${darkYellowBackground}${pillRight}${reset}${darkYellowBackground}${darkForeground} ${chatIcon} #${gossipName} ${gossipPeerCount} ${reset}${darkYellowForeground}${pillRight}${reset}`;
  }
}

// ── Segment: role ────────────────────────────────────────────────────
// Written by `agent-graph node up <graph>/<node> --pid $PPID`.
let roleSegment = '';
const nodeState = readJsonFile(`/tmp/agent-graph/${claudeProcessId}.json`);
const currentNode = String(nodeState?.node ?? '');
if (currentNode) {
  const nodeIcon = String(nodeState?.node_icon ?? roleIcon);
  const graphNickname = String(gossipState?.nickname ?? '');
  const graphGossipId = String(gossipState?.gossip ?? '');
  const graphCounts =
    graphNickname && graphGossipId ? readGraphCounts(graphGossipId, graphNickname) : null;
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

// ── Segment: room membership ─────────────────────────────────────────
// Reader contract is plugins/room/AGENTS.md "Public reader contract": the
// sessions/ directory is stable, but the filename grammar (host-pid-monitor)
// is NOT — find this session's file by reading each candidate and matching
// payload.pid, not by parsing the name. Accept any payload v of 1.x. Member
// count comes from `--action list`, which applies the 90s heartbeat TTL,
// reaps stale entries, and counts self. The node spawn is ~50ms, so the
// count is cached for ROOM_COUNT_TTL_SECONDS and the cache file is the only
// thing touched on most renders.
let roomState: any | null = null;
try {
  outer: for (const roomDirectory of fs.readdirSync('/tmp/room-skill')) {
    const sessionsDirectory = `/tmp/room-skill/${roomDirectory}/sessions`;
    let sessionFiles: string[] = [];
    try {
      sessionFiles = fs.readdirSync(sessionsDirectory);
    } catch {
      continue;
    }
    for (const sessionFile of sessionFiles) {
      if (!sessionFile.endsWith('.json')) continue;
      const candidate = readJsonFile(`${sessionsDirectory}/${sessionFile}`);
      if (candidate && String(candidate.pid ?? '') === claudeProcessId) {
        roomState = candidate;
        break outer;
      }
    }
  }
} catch {
  roomState = null;
}

let roomSegment = '';
if (roomState) {
  const roomVersion = String(roomState?.v ?? '');
  const roomName = String(roomState?.room ?? '');
  const roomNickname = String(roomState?.nickname ?? '');
  const roomRoot = String(roomState?.room_root ?? '');
  if (/^1\./.test(roomVersion) && roomName && roomNickname && roomRoot) {
    const memberCount = readRoomMemberCount(roomName, roomRoot);
    roomSegment = `${cyanForeground}${pillLeft}${cyanBackground}${darkForeground} ${accountIcon} ${roomNickname} ${reset}${cyanForeground}${darkCyanBackground}${pillRight}${reset}${darkCyanBackground}${darkForeground} ${peopleIcon} ${memberCount} ${roomName} ${reset}${darkCyanForeground}${pillRight}${reset}`;
  }
}

// ── Terminal width ───────────────────────────────────────────────────
// Claude Code runs the statusline without a controlling terminal, so $COLUMNS
// / tput / /dev/tty are all unavailable here. Claude Code itself does own a
// tty, though, so walk up the process tree to find an ancestor's tty and read
// its viewport width from there. $STATUSLINE_DEBUG_COLS overrides this for
// tests.
const PROCESS_TREE_DEPTH = 6;
const FALLBACK_COLUMNS = 120;
// Claude Code reserves a right-edge gutter for its own UI chrome, so the
// paintable area is narrower than the pty width; subtracting this matches the
// observed clipping point in Ghostty.
const GUTTER_COLUMNS = 4;
const MINIMUM_COLUMNS = 20;

let columns = process.env.STATUSLINE_DEBUG_COLS ?? '';
let columnsSource = 'env';
let columnsTty = '';
if (!columns) {
  columnsSource = 'fallback';
  let ancestorPid = String(process.ppid);
  for (let depth = 0; depth < PROCESS_TREE_DEPTH; depth++) {
    const ttyName = readProcessField('tty', ancestorPid);
    if (ttyName && ttyName !== '?' && ttyName !== '??' && fs.existsSync(`/dev/${ttyName}`)) {
      try {
        const sttyResult = Bun.spawnSync(['sh', '-c', `stty size < /dev/${ttyName} 2>/dev/null`], {
          stderr: 'ignore',
        });
        const reportedColumns = sttyResult.stdout.toString().trim().split(/\s+/)[1];
        if (reportedColumns) {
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

let availableColumns = Number(columns);
if (!columns || !(availableColumns > 0)) {
  availableColumns = FALLBACK_COLUMNS;
  columnsSource = 'fallback';
}
availableColumns = Math.max(availableColumns - GUTTER_COLUMNS, MINIMUM_COLUMNS);

// ── Render: fit segments to the available width ──────────────────────
// The model segment is always shown first; the rest are appended greedily
// and dropped once the next one would overflow. Widths count Unicode
// codepoints after stripping ANSI, since Nerd Font / Powerline glyphs render
// single-width in modern terminals.
const segments = [
  { name: 'model', value: modelSegment },
  { name: 'dir', value: directorySegment },
  { name: 'rate', value: rateSegment },
  { name: 'role', value: roleSegment },
  { name: 'gossip', value: gossipSegment },
  { name: 'room', value: roomSegment },
  { name: 'git', value: gitSegment },
];
// Promote the gossip pill, then the node pill, so a node reads first and a
// gossip reads right after it.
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

let renderedLine = segmentValues[0];
let usedWidth = segmentWidths[0];
const includedSegments = [segmentNames[0]];
const droppedSegments: string[] = [];
const SEPARATOR_WIDTH = 1;
for (let index = 1; index < segmentValues.length; index++) {
  const segment = segmentValues[index];
  if (!segment) continue;
  const segmentWidth = segmentWidths[index];
  if (usedWidth + SEPARATOR_WIDTH + segmentWidth <= availableColumns) {
    renderedLine = `${renderedLine} ${segment}`;
    usedWidth += SEPARATOR_WIDTH + segmentWidth;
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
