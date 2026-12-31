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
const laptopIcon = '\u{f0322}';
const desktopIcon = '\u{f01c4}';
const towerIcon = '\u{f01c5}';
const serverIcon = '\u{f048b}';
const miniIcon = '\u{f099f}';
const unknownComputerIcon = '\u{f0379}';
const networkIcon = '\u{f0317}';
const internetIcon = '\u{f01e7}';
const robotIcon = '\u{f167a}';
const peopleIcon = '\u{f0849}';
const roleIcon = '\u{f05b5}';
const accountIcon = '\u{f0004}';

// ── Helpers ──────────────────────────────────────────────────────────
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

// Read this session's gossip state file. Every daemon has a record in the
// registry, `<gossipRuntimeBase>/locks/<gossip_prefix>-<nick>.lock`, one JSON
// object that names its state file, wherever its launcher put it. A daemon
// started for an agent session records that session as its owner
// (`owner_pid`, written by `--session-pid`), so the state files of this
// session are the ones whose `owner_pid` is our PID. Across several (two
// gossips, or a record of a dead daemon not swept yet), prefer the freshest
// update. File reads only: no spawns.
function readSessionGossipState(pid: string): any | null {
  let best: any | null = null;
  let bestUpdated = -1;
  const locksDir = `${gossipRuntimeBase}/locks`;
  let locks: string[] = [];
  try {
    locks = fs.readdirSync(locksDir).filter((entry) => entry.endsWith('.lock'));
  } catch {
    return null;
  }
  for (const lock of locks) {
    let record: any;
    try {
      record = JSON.parse(fs.readFileSync(`${locksDir}/${lock}`, 'utf8').trim().split('\n')[0] ?? '');
    } catch {
      continue;
    }
    if (typeof record?.state_file !== 'string') continue;
    const candidate = readJsonFile(record.state_file);
    if (!candidate || String(candidate.owner_pid ?? '') !== pid) continue;
    const updated = Number(candidate.last_updated ?? 0);
    if (updated > bestUpdated) {
      best = candidate;
      bestUpdated = updated;
    }
  }
  return best;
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
function readGraphCounts(
  gossipId: string,
  nickname: string,
  pubkey: string,
): GraphCounts | null {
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
    // The document and `absent` are both keyed by session public key. Two
    // peers can share a nickname, so no entry is looked up by one.
    const peers: Record<string, any> = meta?.document ?? {};
    const absent = new Set<string>(meta?.absent ?? []);
    const own = peers[pubkey];
    const ownNickname = String(own?.nickname ?? '');
    if (own?.instance && own?.hash && own?.node) {
      // The position is a rank, so it has no holes when a peer leaves. A
      // peer that has no `joined_at` (an older skill) sorts after the others.
      const joinedAt = (peer: any) => Number(peer.joined_at ?? Infinity);
      const ownJoinedAt = joinedAt(own);
      let nodePosition = 1;
      let nodeCount = 0;
      let graphCount = 0;
      for (const [peerKey, peer] of Object.entries<any>(peers)) {
        if (absent.has(peerKey) || !peer?.node) continue;
        if (peer.instance !== own.instance || peer.hash !== own.hash) continue;
        graphCount++;
        if (peer.node !== own.node) continue;
        nodeCount++;
        const peerJoinedAt = joinedAt(peer);
        const peerNickname = String(peer.nickname ?? '');
        // Ties on the join time go by nickname, then by key.
        const sortsFirst =
          peerNickname < ownNickname || (peerNickname === ownNickname && peerKey < pubkey);
        if (peerJoinedAt < ownJoinedAt || (peerJoinedAt === ownJoinedAt && sortsFirst)) {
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

// ── Pills ────────────────────────────────────────────────────────────
// A segment has a `full` form and a `collapsed` form. A two-tone pill has a
// left half (identity, higher priority) and a darker right half (detail); its
// collapsed form keeps the left half and closes it with its own pillRight. A
// one-tone pill has nothing to hide, so both forms are the same. See the fit
// step under "Render" for how the forms are chosen.
type Segment = { full: string; collapsed: string };
const noSegment: Segment = { full: '', collapsed: '' };

function onePill(fg: string, bg: string, text: string): Segment {
  const pill = `${fg}${pillLeft}${bg}${darkForeground} ${text} ${reset}${fg}${pillRight}${reset}`;
  return { full: pill, collapsed: pill };
}

function twoPill(
  fg: string,
  bg: string,
  darkFg: string,
  darkBg: string,
  leftText: string,
  rightText: string,
): Segment {
  const left = `${fg}${pillLeft}${bg}${darkForeground} ${leftText} ${reset}`;
  return {
    full: `${left}${fg}${darkBg}${pillRight}${reset}${darkBg}${darkForeground} ${rightText} ${reset}${darkFg}${pillRight}${reset}`,
    collapsed: `${left}${fg}${pillRight}${reset}`,
  };
}

// ── Segment: model + context usage (always shown) ────────────────────
const modelSegment = twoPill(
  tealForeground,
  tealBackground,
  darkTealForeground,
  darkTealBackground,
  `${brainIcon} ${modelName}`,
  `${memoryIcon} ${contextPercent}%`,
);

// ── Segment: working directory ───────────────────────────────────────
const directorySegment = onePill(blueForeground, blueBackground, `${directoryIcon} ${currentDirectory}`);

// ── Segment: rate limits ─────────────────────────────────────────────
// 7d is the left (kept) half and 5h the right (detail) half. A 5h window at
// 0% carries no information, so it is never drawn.
const sevenDayText = `${gaugeLowIcon} 7d ${sevenDayRatePercent}%`;
const rateSegment =
  fiveHourRatePercent === 0
    ? onePill(purpleForeground, purpleBackground, sevenDayText)
    : twoPill(
        purpleForeground,
        purpleBackground,
        darkPurpleForeground,
        darkPurpleBackground,
        sevenDayText,
        `${gaugeIcon} 5h ${fiveHourRatePercent}%`,
      );

// ── Segment: git branch (only inside a repo) ─────────────────────────
let gitSegment = noSegment;
try {
  const repoProbe = Bun.spawnSync(['git', 'rev-parse', '--git-dir'], { stdout: 'ignore', stderr: 'ignore' });
  if (repoProbe.exitCode === 0) {
    const branchResult = Bun.spawnSync(['git', 'branch', '--show-current'], { stderr: 'ignore' });
    const branchName = branchResult.stdout.toString().trim();
    gitSegment = onePill(greenForeground, greenBackground, `${branchIcon} ${branchName}`);
  }
} catch {
  gitSegment = noSegment;
}

// ── Segment: gossip membership ───────────────────────────────────────
// The agent-gossip daemon is the sole writer of its state file; the /gossip-*
// skills only read it. The daemon refreshes last_updated every
// STATE_REFRESH_SECS (~10s) even when membership is unchanged, so a fresh
// timestamp doubles as a liveness signal. The staleness window below is kept
// at ~3x that cadence and is coupled to STATE_REFRESH_SECS in agent-gossip's
// crates/agent-habilis-mesh/src/util/tuning.rs.
//
// The state file is found through the daemon registry, not by its name or by
// walking the process tree: each daemon's `locks/<gossip_prefix>-<nick>.lock`
// record names its state file (which may be anywhere), and the one that is
// ours carries `owner_pid` == the Claude Code PID (readSessionGossipState).
// `ready` is false until the daemon's event loop is serving IPC; a pre-`ready`
// (old-binary) file omits the field, so only an explicit false hides the pill.
const GOSSIP_STALENESS_SECONDS = 30;
let gossipSegment = noSegment;
const gossipState = readSessionGossipState(claudeProcessId);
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
    gossipSegment = twoPill(
      yellowForeground,
      yellowBackground,
      darkYellowForeground,
      darkYellowBackground,
      `${robotIcon} <${gossipNickname}>`,
      `${roomIcon(gossipState)} #${gossipName} ${gossipPeerCount}`,
    );
  }
}

// ── Segment: role ────────────────────────────────────────────────────
// Written by `agent-graph node up <graph>/<node> --pid $PPID`.
let roleSegment = noSegment;
const nodeState = readJsonFile(`/tmp/agent-graph/${claudeProcessId}.json`);
const currentNode = String(nodeState?.node ?? '');
if (currentNode) {
  const nodeIcon = String(nodeState?.node_icon ?? roleIcon);
  const graphNickname = String(gossipState?.nickname ?? '');
  const graphGossipId = String(gossipState?.gossip ?? '');
  const graphPubkey = String(gossipState?.pubkey ?? '');
  const graphCounts =
    graphNickname && graphGossipId && graphPubkey
      ? readGraphCounts(graphGossipId, graphNickname, graphPubkey)
      : null;
  const nodeCountSuffix =
    graphCounts && graphCounts.nodeCount > 1
      ? ` ${graphCounts.nodePosition}/${graphCounts.nodeCount}`
      : '';
  const graphCountSuffix = graphCounts ? ` ${graphCounts.graphCount}` : '';
  const nodeText = `${nodeIcon} ${currentNode}${nodeCountSuffix}`;
  // `graph` is the template, `name` the running instance. A standalone node has
  // a `name` but no `graph`, so it gets no graph pill.
  const instanceName = nodeState?.graph ? String(nodeState.name ?? '') : '';
  if (instanceName) {
    const graphIcon = String(nodeState?.graph_icon ?? roleIcon);
    roleSegment = twoPill(
      pinkForeground,
      pinkBackground,
      darkPinkForeground,
      darkPinkBackground,
      nodeText,
      `${graphIcon} ${instanceName}${graphCountSuffix}`,
    );
  } else {
    roleSegment = onePill(pinkForeground, pinkBackground, nodeText);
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

let roomSegment = noSegment;
if (roomState) {
  const roomVersion = String(roomState?.v ?? '');
  const roomName = String(roomState?.room ?? '');
  const roomNickname = String(roomState?.nickname ?? '');
  const roomRoot = String(roomState?.room_root ?? '');
  if (/^1\./.test(roomVersion) && roomName && roomNickname && roomRoot) {
    const memberCount = readRoomMemberCount(roomName, roomRoot);
    roomSegment = twoPill(
      cyanForeground,
      cyanBackground,
      darkCyanForeground,
      darkCyanBackground,
      `${accountIcon} ${roomNickname}`,
      `${peopleIcon} ${memberCount} ${roomName}`,
    );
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
// Segments are in priority order, highest first. When the line doesn't fit,
// right halves are hidden before whole segments are dropped:
//   1. Choose which segments are shown: the longest prefix that fits with
//      every segment collapsed (the first segment is always shown). Whole
//      segments drop only if even the fully collapsed line overflows.
//   2. Re-expand right halves in priority order while they fit, stopping at
//      the first that doesn't, so the lowest-priority segment always loses
//      its right half first and space freed by a dropped segment is reused.
// Widths count Unicode codepoints after stripping ANSI, since Nerd Font /
// Powerline glyphs render single-width in modern terminals.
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
if (gossipSegment.full) promoteSegment('gossip');
if (roleSegment.full) promoteSegment('role');
// Skip segments that have nothing to show; the first segment is always kept.
const present = segments.filter((s, index) => index === 0 || s.value.full);
const segmentNames = present.map((s) => s.name);
const fullWidths = present.map((s) => printableWidth(s.value.full));
const collapsedWidths = present.map((s) => printableWidth(s.value.collapsed));
const SEPARATOR_WIDTH = 1;

// Step 1: which segments are shown, measured fully collapsed.
let usedWidth = collapsedWidths[0];
let shownCount = 1;
while (
  shownCount < present.length &&
  usedWidth + SEPARATOR_WIDTH + collapsedWidths[shownCount] <= availableColumns
) {
  usedWidth += SEPARATOR_WIDTH + collapsedWidths[shownCount];
  shownCount++;
}

// Step 2: give right halves back in priority order while they fit.
let expandedCount = 0;
while (expandedCount < shownCount) {
  const extra = fullWidths[expandedCount] - collapsedWidths[expandedCount];
  if (usedWidth + extra > availableColumns) break;
  usedWidth += extra;
  expandedCount++;
}

const renderedParts = present
  .slice(0, shownCount)
  .map((s, index) => (index < expandedCount ? s.value.full : s.value.collapsed));
const includedSegments = segmentNames.slice(0, shownCount);
const collapsedSegments = segmentNames
  .slice(expandedCount, shownCount)
  .filter((_, offset) => fullWidths[expandedCount + offset] !== collapsedWidths[expandedCount + offset]);
const droppedSegments = segmentNames.slice(shownCount);

console.log(renderedParts.join(' '));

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
    collapsed: collapsedSegments,
    dropped: droppedSegments,
    segs: present.map((s, index) => ({
      name: s.name,
      width: fullWidths[index],
      collapsed_width: collapsedWidths[index],
      rendered: stripAnsi(s.value.full),
    })),
  };
  try {
    fs.appendFileSync(debugLogPath, `${JSON.stringify(record)}\n`);
  } catch {
    // Best-effort logging; never let it break the statusline.
  }
}
