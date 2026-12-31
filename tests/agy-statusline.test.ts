// Black-box tests for the Antigravity CLI (agy) statusline: spawn the real
// script with a controlled env and an agy session payload on stdin, then
// assert on what it renders.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const REPO = decodeURIComponent(new URL('../', import.meta.url).pathname);
const SCRIPT = `${REPO}src/agy-statusline.ts`;
const PLUG_SCRIPT = `${REPO}scripts/plug.ts`;
const UNPLUG_SCRIPT = `${REPO}scripts/unplug.ts`;

const brainIcon = '\u{f01a7}';
const memoryIcon = '\u{f035b}';
const boltIcon = '\u{f140c}';
const directoryIcon = '\u{f0256}';
const branchIcon = '\u{f062c}';
const gaugeIcon = '\u{f029a}';
const gaugeLowIcon = '\u{f0298}';
const peopleIcon = '\u{f0849}';
const taskIcon = '\u{f0493}';
const clipboardIcon = '\u{f0192}';
const playIcon = '\u{f040a}';
const editIcon = '\u{f03eb}';
const shieldIcon = '\u{f0498}';
const pillLeft = '\u{e0b6}';
const pillRight = '\u{e0b4}';

function render(session: unknown, env: Record<string, string> = {}): string {
  const result = Bun.spawnSync(['bun', 'run', SCRIPT], {
    stdin: Buffer.from(typeof session === 'string' ? session : JSON.stringify(session)),
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
  });
  if (result.exitCode !== 0) {
    throw new Error(`statusline exited ${result.exitCode}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

function renderViaShell(session: unknown, env: Record<string, string> = {}): string {
  // Mirrors how agy runs statusLine.command (`sh -c`), adding an intermediate
  // shell between the harness PID and the statusline script.
  const result = Bun.spawnSync(['sh', '-c', `bun run "${SCRIPT}"`], {
    stdin: Buffer.from(JSON.stringify(session)),
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
  });
  if (result.exitCode !== 0) {
    throw new Error(`statusline exited ${result.exitCode}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

// The script takes the node state of its nearest ancestor that has one. When the
// test run is inside an agent that holds a graph node, that is the agent's file.
// An empty state for this process, the nearest ancestor, hides it.
const nodeFile = `/tmp/agent-graph/${process.pid}.json`;
beforeEach(() => {
  fs.mkdirSync('/tmp/agent-graph', { recursive: true });
  fs.writeFileSync(nodeFile, '{}');
});
afterEach(() => fs.rmSync(nodeFile, { force: true }));

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');
const printableWidth = (text: string) => Array.from(stripAnsi(text).trimEnd()).length;

// The gossip state file is found through the agent-gossip daemon registry:
// `/tmp/agent-gossip-<uid>/locks/*.lock`, whose first line is a JSON record
// naming the daemon's state file. These tests write into the live registry, so
// each record gets a unique name and is removed with its state file afterwards.
const gossipLocksDir = `/tmp/agent-gossip-${process.getuid!()}/locks`;
// The harness PID is this test process: the script runs under it, directly or
// through a `sh -c` launcher.
const ownedState = (extra: Record<string, unknown> = {}) => ({
  ready: true,
  owner_pid: process.pid,
  last_updated: Math.floor(Date.now() / 1000),
  ...extra,
});
function withGossipStates<T>(states: Record<string, unknown>[], run: () => T): T {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'statusline-test-state-'));
  const tag = `statusline-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const lockFiles: string[] = [];
  try {
    fs.mkdirSync(gossipLocksDir, { recursive: true });
    states.forEach((state, index) => {
      const stateFile = `${stateDir}/state-${index}.json`;
      fs.writeFileSync(stateFile, JSON.stringify(state));
      const lockFile = `${gossipLocksDir}/${tag}-${index}.lock`;
      lockFiles.push(lockFile);
      const record = { pid: 1, start: 1, mesh: 'test-mesh', nickname: `test-${index}`, state_file: stateFile };
      fs.writeFileSync(lockFile, `${JSON.stringify(record)}\n`);
    });
    return run();
  } finally {
    for (const lockFile of lockFiles) fs.rmSync(lockFile, { force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

const baseSession = (overrides: Record<string, unknown> = {}) => ({
  model: { id: 'gemini-4-neon', display_name: 'Gemini 4 Neon (High)', effort: 'high' },
  context_window: {
    context_window_size: 1048576,
    used_percentage: 27.8,
    total_input_tokens: 12450,
    total_output_tokens: 3400,
  },
  workspace: { current_dir: '/tmp' },
  vcs: { type: 'git', branch: 'main' },
  terminal_width: 240,
  ...overrides,
});

describe('model and effort separation', () => {
  test('strips parenthetical effort from model name and renders a separate effort pill', () => {
    const plain = stripAnsi(render(baseSession()));
    expect(plain).toContain(`${pillLeft} ${brainIcon} Gemini 4 Neon ${pillRight} ${memoryIcon} 27% ${pillRight}`);
    expect(plain).toContain(`${pillLeft} ${boltIcon} high ${pillRight}`);
    expect(plain).not.toContain('(High)');
  });

  test('derives effort from parenthetical display_name when model.effort is omitted', () => {
    const plain = stripAnsi(
      render(
        baseSession({
          model: { id: 'gemini-4-neon', display_name: 'Gemini 4 Neon (XHigh)' },
        }),
      ),
    );
    expect(plain).toContain(`${brainIcon} Gemini 4 Neon ${pillRight}`);
    expect(plain).toContain(`${pillLeft} ${boltIcon} xhigh ${pillRight}`);
  });

  test('strips bare trailing effort labels and prefers explicit model.effort', () => {
    const plain = stripAnsi(
      render(
        baseSession({
          model: { id: 'gemini-4-carbon', display_name: 'Gemini 4 Carbon High', effort: 'max' },
        }),
      ),
    );
    expect(plain).toContain(`${brainIcon} Gemini 4 Carbon ${pillRight}`);
    expect(plain).toContain(`${pillLeft} ${boltIcon} max ${pillRight}`);
  });

  test('derives effort from model.id when display_name is already bare and model.effort is omitted', () => {
    const plain = stripAnsi(
      render(
        baseSession({
          model: { id: 'Gemini 4 Argon (Medium)', display_name: 'Gemini 4 Argon' },
        }),
      ),
    );
    expect(plain).toContain(`${brainIcon} Gemini 4 Argon ${pillRight}`);
    expect(plain).toContain(`${pillLeft} ${boltIcon} medium ${pillRight}`);
  });

  test('omits effort pill when no effort is present', () => {
    const plain = stripAnsi(
      render(
        baseSession({
          model: { id: 'gemini-4-hydrogen', display_name: 'Gemini 4 Hydrogen' },
        }),
      ),
    );
    expect(plain).toContain(`${brainIcon} Gemini 4 Hydrogen ${pillRight}`);
    expect(plain).not.toContain(boltIcon);
  });

  test('handles model: null and empty/invalid stdin gracefully', () => {
    const nullModel = stripAnsi(render(baseSession({ model: null })));
    expect(nullModel).toContain(`${brainIcon} ... ${pillRight}`);
    expect(nullModel).not.toContain(boltIcon);

    const empty = stripAnsi(render({}));
    expect(empty).toContain(`${brainIcon} ... ${pillRight} ${memoryIcon} 0% ${pillRight}`);

    const invalid = stripAnsi(render('not-json'));
    expect(invalid).toContain(`${brainIcon} ... ${pillRight}`);
  });
});

describe('directory and git', () => {
  test('contracts workspace directory fish-style and falls back to cwd', () => {
    const home = process.env.HOME ?? '';
    const plain = stripAnsi(
      render(
        baseSession({
          workspace: undefined,
          cwd: `${home}/Developer/.config/agent-statusline`,
        }),
      ),
    );
    expect(plain).toContain(`${directoryIcon} ~/D/.c/agent-statusline ${pillRight}`);
  });

  test('prefers vcs.branch from payload and falls back to git probe when absent', () => {
    const fromPayload = stripAnsi(render(baseSession({ vcs: { branch: 'feat/agy' } })));
    expect(fromPayload).toContain(`${branchIcon} feat/agy ${pillRight}`);

    const fromRepo = stripAnsi(
      render(baseSession({ vcs: undefined, workspace: { current_dir: REPO } })),
    );
    expect(fromRepo).toContain(branchIcon);

    const outsideRepo = stripAnsi(
      render(baseSession({ vcs: undefined, workspace: { current_dir: '/tmp' } })),
    );
    expect(outsideRepo).not.toContain(branchIcon);
  });
});

describe('mode pill', () => {
  test('renders mode with dedicated icons for plan, auto, accept-edits, and default', () => {
    expect(stripAnsi(render(baseSession({ mode: 'plan' })))).toContain(
      `${pillLeft} ${clipboardIcon} plan ${pillRight}`,
    );
    expect(stripAnsi(render(baseSession({ mode: 'auto' })))).toContain(
      `${pillLeft} ${playIcon} auto ${pillRight}`,
    );
    expect(stripAnsi(render(baseSession({ mode: 'accept-edits' })))).toContain(
      `${pillLeft} ${editIcon} accept-edits ${pillRight}`,
    );
    expect(stripAnsi(render(baseSession({ mode: 'default' })))).toContain(
      `${pillLeft} ${shieldIcon} default ${pillRight}`,
    );
  });

  test('reads agy cycle_mode and fallback fields', () => {
    expect(stripAnsi(render(baseSession({ cycle_mode: 'accept-edits' })))).toContain(
      `${pillLeft} ${editIcon} accept-edits ${pillRight}`,
    );
    expect(stripAnsi(render(baseSession({ cycle_mode: 'plan' })))).toContain(
      `${pillLeft} ${clipboardIcon} plan ${pillRight}`,
    );
    expect(stripAnsi(render(baseSession({ agent_mode: 'auto' })))).toContain(
      `${pillLeft} ${playIcon} auto ${pillRight}`,
    );
    expect(stripAnsi(render(baseSession({ permission_mode: 'accept-edits' })))).toContain(
      `${pillLeft} ${editIcon} accept-edits ${pillRight}`,
    );
    expect(stripAnsi(render(baseSession({ plan_mode: true })))).toContain(
      `${pillLeft} ${clipboardIcon} plan ${pillRight}`,
    );
  });

  test('omits mode pill when no mode field is present', () => {
    const plain = stripAnsi(render(baseSession()));
    expect(plain).not.toContain(clipboardIcon);
    expect(plain).not.toContain(playIcon);
    expect(plain).not.toContain(editIcon);
    expect(plain).not.toContain(shieldIcon);
  });
});

describe('quota / rate limits (5h & 7d)', () => {
  const sampleQuota = {
    'gemini-5h': { remaining_fraction: 0.9110129, reset_in_seconds: 16673 },
    'gemini-weekly': { remaining_fraction: 0.9652532, reset_in_seconds: 603473 },
    '3p-5h': { remaining_fraction: 0.75, reset_in_seconds: 12000 },
    '3p-weekly': { remaining_fraction: 0.6, reset_in_seconds: 500000 },
  };

  test('uses gemini-5h and gemini-weekly buckets for Gemini models', () => {
    const plain = stripAnsi(render(baseSession({ quota: sampleQuota })));
    expect(plain).toContain(
      `${pillLeft} ${gaugeIcon} 5h 9% ${pillRight} ${gaugeLowIcon} 7d 3% ${pillRight}`,
    );
  });

  test('uses 3p-5h and 3p-weekly buckets for third-party models', () => {
    const plain = stripAnsi(
      render(
        baseSession({
          model: { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6 (Thinking)' },
          quota: sampleQuota,
        }),
      ),
    );
    expect(plain).toContain(
      `${pillLeft} ${gaugeIcon} 5h 25% ${pillRight} ${gaugeLowIcon} 7d 40% ${pillRight}`,
    );
  });

  test('omits rate-limit pill when quota is absent', () => {
    const plain = stripAnsi(render(baseSession()));
    expect(plain).not.toContain(gaugeIcon);
    expect(plain).not.toContain(gaugeLowIcon);
  });
});

describe('subagents and background tasks', () => {
  test('renders subagents and background task pills only when counts > 0', () => {
    const active = stripAnsi(
      render(
        baseSession({
          subagents: [{ id: 'a' }, { id: 'b' }],
          task_count: 3,
        }),
      ),
    );
    expect(active).toContain(`${pillLeft} ${peopleIcon} 2 ${pillRight}`);
    expect(active).toContain(`${pillLeft} ${taskIcon} 3 ${pillRight}`);

    const idle = stripAnsi(render(baseSession({ subagents: [], task_count: 0 })));
    expect(idle).not.toContain(peopleIcon);
    expect(idle).not.toContain(taskIcon);
  });

  test('falls back to background_tasks array when task_count is absent', () => {
    const plain = stripAnsi(
      render(
        baseSession({
          task_count: undefined,
          background_tasks: [{ id: 't1' }],
        }),
      ),
    );
    expect(plain).toContain(`${pillLeft} ${taskIcon} 1 ${pillRight}`);
  });
});

describe('terminal width awareness', () => {
  test('drops trailing pills cleanly when terminal_width is narrow', () => {
    const full = stripAnsi(
      render(
        baseSession({
          subagents: [{ id: 'a' }],
          task_count: 2,
          terminal_width: 240,
        }),
      ),
    );
    expect(full).toContain(taskIcon);
    expect(full).toContain(peopleIcon);

    // Narrow enough to fit model + effort + dir, but not subagents/tasks.
    const narrow = render(
      baseSession({
        subagents: [{ id: 'a' }],
        task_count: 2,
        terminal_width: 55,
      }),
    );
    const narrowPlain = stripAnsi(narrow);
    expect(printableWidth(narrow)).toBeLessThanOrEqual(51); // 55 - GUTTER_COLUMNS(4)
    expect(narrowPlain).toContain('Gemini 4 Neon');
    expect(narrowPlain).not.toContain(taskIcon);
    expect(narrowPlain).not.toContain(peopleIcon);
  });

  test('renders nothing when terminal_width cannot fit even the first pill', () => {
    const tiny = render(baseSession({ terminal_width: 12 }));
    expect(tiny.trim()).toBe('');
  });

  test('STATUSLINE_DEBUG_COLS overrides terminal_width', () => {
    const out = render(baseSession({ terminal_width: 240 }), { STATUSLINE_DEBUG_COLS: '45' });
    expect(printableWidth(out)).toBeLessThanOrEqual(41);
    expect(stripAnsi(out)).not.toContain(branchIcon);
  });
});

describe('role segment', () => {
  // The nearest ancestor of the script is this test process.
  const graphNode = { node: 'worker', node_icon: 'N', graph: 'dev-team', graph_icon: 'G' };

  function renderWithNode(state: Record<string, unknown>): string {
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(nodeFile, JSON.stringify(state));
    try {
      return stripAnsi(render(baseSession()));
    } finally {
      fs.rmSync(nodeFile);
    }
  }

  test('shows the node and the instance name with their icons, not the graph template', () => {
    const plain = renderWithNode({ ...graphNode, name: 'a3f9c1d' });
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d ${pillRight}`);
    expect(plain).not.toContain('dev-team');
  });

  test('shows only the node for a graph node without an instance name', () => {
    const plain = renderWithNode(graphNode);
    expect(plain).toContain(` N worker ${pillRight}`);
    expect(plain).not.toContain('dev-team');
    expect(plain).not.toContain('undefined');
  });

  test('shows the new instance name on the render after a rename', () => {
    renderWithNode({ ...graphNode, name: 'a3f9c1d' });
    const plain = renderWithNode({ ...graphNode, name: 'renamed' });
    expect(plain).toContain(` G renamed ${pillRight}`);
    expect(plain).not.toContain('a3f9c1d');
  });

  test('shows only the node for a node outside a graph', () => {
    const plain = renderWithNode({ node: 'solo', node_icon: 'N', name: 'mine' });
    expect(plain).toContain(` N solo ${pillRight}`);
    expect(plain).not.toContain('mine');
  });
});

describe('role segment counts', () => {
  const cacheFile = `/tmp/statusline-cache/graph-${process.pid}.json`;
  const gossipId = 'FD4qwgQxZTV7s8nfLVGA98pFjtWUr3jV9MFk1A8QxH7gK2ZsoQJnx5ZZTrHksxB2nt';
  const inGraph = (nickname: string, node: string, joinedAt = 10) => ({
    nickname,
    instance: 'i1',
    graph: 'squad',
    hash: 'h1',
    node,
    joined_at: joinedAt,
  });

  // `peers` is the meta document, keyed by session public key; this session is
  // `key-me`. A null `peers` makes the fake agent-gossip fail.
  function renderWithPeers(
    peers: Record<string, unknown> | null,
    absent: string[] = [],
    state: Record<string, unknown> = {},
  ): string {
    const binDir = fs.mkdtempSync('/tmp/fake-agent-gossip-');
    const metaFile = `${binDir}/meta.json`;
    fs.writeFileSync(metaFile, JSON.stringify({ ok: true, document: peers, absent }));
    // Like the real binary, reject a gossip that is not the id.
    const body = peers === null ? 'exit 1' : `[ "$4" = "${gossipId}" ] || exit 1\ncat ${metaFile}`;
    fs.writeFileSync(`${binDir}/agent-gossip`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.writeFileSync(nodeFile, JSON.stringify({ node: 'worker', node_icon: 'N', graph: 'squad', graph_icon: 'G', name: 'a3f9c1d' }));
    fs.rmSync(cacheFile, { force: true });
    try {
      return withGossipStates(
        [ownedState({ gossip: gossipId, nickname: 'me', pubkey: 'key-me', name: 'fin-lion', ...state })],
        () => stripAnsi(render(baseSession({ terminal_width: 400 }), { PATH: `${binDir}:${process.env.PATH}` })),
      );
    } finally {
      fs.rmSync(binDir, { recursive: true });
      fs.rmSync(cacheFile, { force: true });
    }
  }

  test('shows the position in the node and the peers of the graph', () => {
    const plain = renderWithPeers({
      'key-me': inGraph('me', 'worker', 20),
      'key-a': inGraph('a', 'worker', 10),
      'key-b': inGraph('b', 'advisor', 30),
    });
    expect(plain).toContain(` N worker 2/2 ${pillRight} G a3f9c1d 3 ${pillRight}`);
  });

  test('does not count an absent peer or a peer of another graph', () => {
    const plain = renderWithPeers(
      {
        'key-me': inGraph('me', 'worker'),
        'key-gone': inGraph('gone', 'worker'),
        'key-other': { ...inGraph('other', 'worker'), hash: 'h2' },
      },
      ['key-gone'],
    );
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d 1 ${pillRight}`);
  });

  test('counts two peers that share a nickname apart, and orders them by key', () => {
    const later = renderWithPeers({ 'key-me': inGraph('me', 'worker'), 'key-z': inGraph('me', 'worker') });
    expect(later).toContain(` N worker 1/2 ${pillRight} G a3f9c1d 2 ${pillRight}`);
    const earlier = renderWithPeers({ 'key-me': inGraph('me', 'worker'), 'key-a': inGraph('me', 'worker') });
    expect(earlier).toContain(` N worker 2/2 ${pillRight} G a3f9c1d 2 ${pillRight}`);
  });

  test('orders peers with the same join time by nickname before key', () => {
    const plain = renderWithPeers({ 'key-me': inGraph('me', 'worker'), 'key-z': inGraph('ann', 'worker') });
    expect(plain).toContain(` N worker 2/2 ${pillRight}`);
  });

  test('shows no numbers without a pubkey or when agent-gossip fails', () => {
    const bare = ` N worker ${pillRight} G a3f9c1d ${pillRight}`;
    // A full entry under the key "": a script that reads it without a pubkey
    // would show counts.
    const peers = { '': inGraph('me', 'worker') };
    expect(renderWithPeers(peers, [], { pubkey: undefined })).toContain(bare);
    expect(renderWithPeers(null)).toContain(bare);
  });
});

describe('role and gossip via ancestor PID (sh -c)', () => {
  const cacheFile = `/tmp/statusline-cache/graph-${process.pid}.json`;

  test('discovers role and gossip through sh -c and orders role -> gossip -> mode -> model -> effort -> dir -> rate -> git -> subagents -> tasks', () => {
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(
      nodeFile,
      JSON.stringify({ node: 'worker', node_icon: 'R', graph: 'squad', graph_icon: 'G' }),
    );
    let plain: string;
    try {
      plain = withGossipStates([ownedState({ nickname: 'nick', name: 'room', peer_count: 2 })], () =>
        stripAnsi(
          renderViaShell(
            baseSession({
              cycle_mode: 'plan',
              quota: {
                'gemini-5h': { remaining_fraction: 0.9 },
                'gemini-weekly': { remaining_fraction: 0.95 },
              },
              subagents: [{ id: 's1' }],
              task_count: 1,
              terminal_width: 320,
            }),
          ),
        ),
      );
    } finally {
      fs.rmSync(nodeFile, { force: true });
      fs.rmSync(cacheFile, { force: true });
    }

    const positions = [
      plain.indexOf(' R worker '),
      plain.indexOf(' #room 2 '),
      plain.indexOf(`${clipboardIcon} plan`),
      plain.indexOf(`${brainIcon} Gemini 4 Neon`),
      plain.indexOf(`${boltIcon} high`),
      plain.indexOf(`${directoryIcon} /tmp`),
      plain.indexOf(`${gaugeIcon} 5h 10%`),
      plain.indexOf(`${branchIcon} main`),
      plain.indexOf(`${peopleIcon} 1`),
      plain.indexOf(`${taskIcon} 1`),
    ];
    for (const pos of positions) expect(pos).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i]).toBeGreaterThan(positions[i - 1]);
    }
  });

  test('finds the registry state file owned by the harness via sh -c and prefers the freshest', () => {
    const now = Math.floor(Date.now() / 1000);
    const plain = withGossipStates(
      [
        ownedState({ nickname: 'stale-nick', name: 'stale-room', peer_count: 1, last_updated: now - 90 }),
        ownedState({ nickname: 'pane-shade', name: 'exempt-spruce', peer_count: 2, last_updated: now }),
        ownedState({ nickname: 'foreign-nick', name: 'foreign-room', owner_pid: 1, last_updated: now + 5 }),
      ],
      () => stripAnsi(renderViaShell(baseSession({ terminal_width: 320 }))),
    );
    expect(plain).toContain(' <pane-shade> ');
    expect(plain).toContain(' #exempt-spruce 2 ');
    expect(plain).not.toContain('stale-nick');
    expect(plain).not.toContain('foreign-nick');
  });

  test('does not leak gossip state from a parent or sibling process above the harness', () => {
    // Simulate a sibling/parent session: register a state file owned by this
    // test runner PID, then spawn an intermediate non-launcher harness process
    // (`bun -e`) that invokes agy-statusline.ts via `sh -c`. Because `bun -e` is
    // the owning harness, `agy-statusline.ts` must stop at `bun -e` and not
    // match the state file owned by this test runner.
    withGossipStates([ownedState({ nickname: 'other-tab', name: 'other-room', peer_count: 4 })], () => {
      const childHarness = Bun.spawnSync(
        [
          'bun',
          '-e',
          `const r = Bun.spawnSync(['sh', '-c', 'bun run ' + JSON.stringify(process.argv[1])], { stdin: Buffer.from(process.argv[2]) }); process.stdout.write(r.stdout);`,
          SCRIPT,
          JSON.stringify(baseSession({ terminal_width: 320 })),
        ],
        {
          env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
          stderr: 'pipe',
        },
      );
      expect(childHarness.exitCode).toBe(0);
      const plain = stripAnsi(childHarness.stdout.toString());
      expect(plain).not.toContain('other-tab');
      expect(plain).not.toContain('#other-room');
    });
  });
});

// Each case is a label, the fields the daemon adds to the state file, and the icon.
const roomIconCases: [string, Record<string, unknown>, string][] = [
  ['a local room on a laptop', { visibility: 'local', computer: 'laptop' }, '\u{f0322}'],
  ['a local room on a desktop', { visibility: 'local', computer: 'desktop' }, '\u{f01c4}'],
  ['a local room on a tower', { visibility: 'local', computer: 'tower' }, '\u{f01c5}'],
  ['a local room on a server', { visibility: 'local', computer: 'server' }, '\u{f048b}'],
  ['a local room on a mini', { visibility: 'local', computer: 'mini' }, '\u{f099f}'],
  ['a local room on a computer that is not known', { visibility: 'local' }, '\u{f0379}'],
  ['a local room with an odd computer', { visibility: 'local', computer: 'toaster' }, '\u{f0379}'],
  ['a network room', { visibility: 'network', computer: 'laptop' }, '\u{f0317}'],
  ['an internet room', { visibility: 'internet', computer: 'laptop' }, '\u{f01e7}'],
  ['a state file without a visibility', { computer: 'laptop' }, '\u{f0ede}'],
  ['an odd visibility', { visibility: 'galaxy', computer: 'laptop' }, '\u{f0ede}'],
];

describe('room visibility icon', () => {
  const renderRoom = (fields: Record<string, unknown>) =>
    withGossipStates([ownedState(fields)], () =>
      stripAnsi(render(baseSession({ terminal_width: 400 }))),
    );

  const plainWith = (fields: Record<string, unknown>) =>
    renderRoom({ nickname: 'me', name: 'fin-lion', peer_count: 3, ...fields });

  test.each(roomIconCases)('%s', (_label, fields, icon) => {
    const plain = plainWith(fields);
    expect(plain).toContain(` ${icon} #fin-lion 3 `);
    // The icon changes; the width of the line does not.
    expect(Array.from(plain)).toHaveLength(Array.from(plainWith({})).length);
  });
});

describe('plug and unplug for agy (isolated HOME)', () => {
  test('plug symlinks agy-statusline.ts and merges settings.json; unplug removes both', () => {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-statusline-home-'));
    const agyDir = path.join(fakeHome, '.gemini', 'antigravity-cli');
    const agySettings = path.join(agyDir, 'settings.json');
    const agyLink = path.join(agyDir, 'agy-statusline.ts');

    try {
      fs.mkdirSync(agyDir, { recursive: true });
      fs.writeFileSync(agySettings, JSON.stringify({ theme: 'tokyo-night' }, null, 2));

      const plugRes = Bun.spawnSync(['bun', 'run', PLUG_SCRIPT], {
        env: { PATH: process.env.PATH ?? '', HOME: fakeHome },
        stderr: 'pipe',
      });
      expect(plugRes.exitCode).toBe(0);

      expect(fs.lstatSync(agyLink).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(agyLink)).toBe(SCRIPT);

      const pluggedCfg = JSON.parse(fs.readFileSync(agySettings, 'utf8'));
      expect(pluggedCfg.theme).toBe('tokyo-night');
      expect(pluggedCfg.statusLine).toEqual({
        type: 'command',
        command: '~/.gemini/antigravity-cli/agy-statusline.ts',
        enabled: true,
        padding: 0,
        stack_with_default: false,
      });

      const unplugRes = Bun.spawnSync(['bun', 'run', UNPLUG_SCRIPT], {
        env: { PATH: process.env.PATH ?? '', HOME: fakeHome },
        stderr: 'pipe',
      });
      expect(unplugRes.exitCode).toBe(0);

      expect(fs.existsSync(agyLink)).toBe(false);
      const unpluggedCfg = JSON.parse(fs.readFileSync(agySettings, 'utf8'));
      expect(unpluggedCfg.theme).toBe('tokyo-night');
      expect(unpluggedCfg.statusLine).toBeUndefined();
    } finally {
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
