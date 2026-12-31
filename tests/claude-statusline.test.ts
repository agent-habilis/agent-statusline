// Black-box tests for the Claude Code statusline: spawn the real script with a
// controlled env and a session payload on stdin, then assert on what it renders.
// The env must be controlled explicitly because the model-name resolution reads
// ANTHROPIC_DEFAULT_* — inheriting the developer's own Bedrock config would make
// these results depend on whose machine they run on.
import { afterAll, describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';

const SCRIPT = new URL('../src/claude-statusline.ts', import.meta.url).pathname;

const brainIcon = '\u{f01a7}';
const pillRight = '\u{e0b4}';

const OPUS_ARN = 'arn:aws:bedrock:us-east-1:111122223333:application-inference-profile/aaaaaaaaaaaa';
const SONNET_ARN = 'arn:aws:bedrock:us-east-1:111122223333:application-inference-profile/bbbbbbbbbbbb';
const HAIKU_ARN = 'arn:aws:bedrock:us-east-1:111122223333:application-inference-profile/cccccccccccc';

const BEDROCK_ENV = {
  ANTHROPIC_DEFAULT_OPUS_MODEL: OPUS_ARN,
  ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'Opus 5',
  ANTHROPIC_DEFAULT_SONNET_MODEL: SONNET_ARN,
  ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'Sonnet 5',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: HAIKU_ARN,
  ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'Haiku 4.5',
};

function render(session: unknown, env: Record<string, string> = {}): string {
  const result = Bun.spawnSync(['bun', 'run', SCRIPT], {
    stdin: Buffer.from(JSON.stringify(session)),
    stderr: 'pipe',
    // A fixed env, not process.env: keeps ANTHROPIC_DEFAULT_* out unless a test
    // opts in. PATH is needed for the git/ps subprocesses the script shells out to.
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
  });
  if (result.exitCode !== 0) {
    throw new Error(`statusline exited ${result.exitCode}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

// The gossip state file is found through the agent-gossip daemon registry:
// `/tmp/agent-gossip-<uid>/locks/*.lock`, whose first line is a JSON record
// naming the daemon's state file. These tests write into the live registry, so
// each record gets a unique name and is removed with its state file afterwards.
const gossipLocksDir = `/tmp/agent-gossip-${process.getuid!()}/locks`;
type GossipDaemon = { state?: Record<string, unknown> | string; record?: string };
// The script's parent is this test process, so its "Claude Code PID" is ours.
const ownedState = (extra: Record<string, unknown> = {}) => ({
  ready: true,
  owner_pid: process.pid,
  last_updated: Math.floor(Date.now() / 1000),
  ...extra,
});
function withGossipDaemons<T>(daemons: GossipDaemon[], run: () => T): T {
  const stateDir = fs.mkdtempSync(`${os.tmpdir()}/statusline-test-state-`);
  const tag = `statusline-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const lockFiles: string[] = [];
  try {
    fs.mkdirSync(gossipLocksDir, { recursive: true });
    daemons.forEach((daemon, index) => {
      const stateFile = `${stateDir}/state-${index}.json`;
      if (daemon.state !== undefined) {
        fs.writeFileSync(stateFile, typeof daemon.state === 'string' ? daemon.state : JSON.stringify(daemon.state));
      }
      const lockFile = `${gossipLocksDir}/${tag}-${index}.lock`;
      lockFiles.push(lockFile);
      const record = { pid: 1, start: 1, mesh: 'test-mesh', nickname: `test-${index}`, state_file: stateFile };
      fs.writeFileSync(lockFile, daemon.record ?? `${JSON.stringify(record)}\n`);
    });
    return run();
  } finally {
    for (const lockFile of lockFiles) fs.rmSync(lockFile, { force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

// The model name is whatever sits between the brain icon and the pill that
// closes the model half of the segment.
function modelNameOf(session: unknown, env?: Record<string, string>): string {
  const plain = stripAnsi(render(session, env));
  const match = plain.match(new RegExp(`${brainIcon} (.*?) ${pillRight}`, 'u'));
  if (!match) throw new Error(`no model segment in output: ${JSON.stringify(plain)}`);
  return match[1];
}

const sessionWith = (model: Record<string, unknown>) => ({
  model,
  context_window: { used_percentage: 42 },
  workspace: { current_dir: '/tmp' },
});

// Bedrock hands Claude Code an opaque ARN, which it echoes into both fields.
const bedrockSession = (arn: string) => sessionWith({ id: arn, display_name: arn });

describe('Bedrock ARN resolution', () => {
  test('resolves an inference-profile ARN to its configured friendly name', () => {
    expect(modelNameOf(bedrockSession(OPUS_ARN), BEDROCK_ENV)).toBe('Opus 5');
  });

  test('picks the matching tier rather than the first configured one', () => {
    expect(modelNameOf(bedrockSession(SONNET_ARN), BEDROCK_ENV)).toBe('Sonnet 5');
    expect(modelNameOf(bedrockSession(HAIKU_ARN), BEDROCK_ENV)).toBe('Haiku 4.5');
  });

  test('matches on id when display_name is already a friendly name', () => {
    const session = sessionWith({ id: SONNET_ARN, display_name: SONNET_ARN });
    expect(modelNameOf(session, BEDROCK_ENV)).toBe('Sonnet 5');
  });

  test('renders the full model segment with context percentage intact', () => {
    const plain = stripAnsi(render(bedrockSession(OPUS_ARN), BEDROCK_ENV));
    expect(plain).toContain(`${brainIcon} Opus 5 `);
    expect(plain).toContain('42%');
    expect(plain).not.toContain('arn:aws:bedrock');
  });
});

describe('1M context suffix', () => {
  test('strips [1m] before matching and appends a compact badge', () => {
    expect(modelNameOf(bedrockSession(`${OPUS_ARN}[1m]`), BEDROCK_ENV)).toBe('Opus 5 1M');
  });

  test('adds the badge when only the id carries the suffix', () => {
    const session = sessionWith({ id: `${OPUS_ARN}[1m]`, display_name: OPUS_ARN });
    expect(modelNameOf(session, BEDROCK_ENV)).toBe('Opus 5 1M');
  });

  test('does not add the badge for a plain ARN', () => {
    expect(modelNameOf(bedrockSession(OPUS_ARN), BEDROCK_ENV)).toBe('Opus 5');
  });
});

describe('first-party display names pass through untouched', () => {
  test('keeps an already-resolved name', () => {
    const session = sessionWith({ id: 'claude-opus-4-8', display_name: 'Opus 4.8' });
    expect(modelNameOf(session)).toBe('Opus 4.8');
  });

  test('keeps a resolved name even when Bedrock vars are set', () => {
    const session = sessionWith({ id: 'claude-opus-4-8', display_name: 'Opus 4.8' });
    expect(modelNameOf(session, BEDROCK_ENV)).toBe('Opus 4.8');
  });

  test('strips the verbose parenthetical context suffix', () => {
    const session = sessionWith({ id: 'claude-sonnet-5', display_name: 'Sonnet 4.5 (1M context)' });
    expect(modelNameOf(session)).toBe('Sonnet 4.5');
  });
});

describe('fallbacks when no mapping is available', () => {
  test('degrades an unmapped ARN to its trailing resource id', () => {
    const unknown = 'arn:aws:bedrock:us-east-1:999999999999:application-inference-profile/zzzzzzzzzzzz';
    expect(modelNameOf(bedrockSession(unknown), BEDROCK_ENV)).toBe('zzzzzzzzzzzz');
  });

  test('degrades an ARN to its resource id when no env pairs exist at all', () => {
    expect(modelNameOf(bedrockSession(OPUS_ARN))).toBe('aaaaaaaaaaaa');
  });

  test('ignores a tier whose MODEL is set but MODEL_NAME is missing', () => {
    expect(modelNameOf(bedrockSession(OPUS_ARN), { ANTHROPIC_DEFAULT_OPUS_MODEL: OPUS_ARN })).toBe(
      'aaaaaaaaaaaa',
    );
  });

  test('falls back to the placeholder when the payload has no model', () => {
    const session = { context_window: { used_percentage: 0 }, workspace: { current_dir: '/tmp' } };
    expect(modelNameOf(session, BEDROCK_ENV)).toBe('...');
  });

  test('survives an empty payload', () => {
    expect(modelNameOf({}, BEDROCK_ENV)).toBe('...');
  });
});

describe('role segment', () => {
  // The script keys the node file by its parent pid, which is this test process.
  const stateFile = `/tmp/agent-graph/${process.pid}.json`;
  const session = sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' });

  function renderWithNode(state: Record<string, unknown>): string {
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state));
    try {
      // A fixed width: a narrow pane would otherwise collapse the graph half.
      return stripAnsi(render(session, { STATUSLINE_DEBUG_COLS: '400' }));
    } finally {
      fs.rmSync(stateFile);
    }
  }

  const graphNode = { node: 'worker', node_icon: 'N', graph: 'dev-team', graph_icon: 'G' };

  test('shows the node and the instance name with their icons, not the graph template', () => {
    const plain = renderWithNode({ pid: process.pid, ...graphNode, name: 'a3f9c1d' });
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d ${pillRight}`);
    expect(plain).not.toContain('dev-team');
  });

  test('shows only the node for a graph node without an instance name', () => {
    const plain = renderWithNode({ pid: process.pid, ...graphNode });
    expect(plain).toContain(` N worker ${pillRight}`);
    expect(plain).not.toContain('dev-team');
    expect(plain).not.toContain('undefined');
  });

  test('shows the new instance name on the render after a rename', () => {
    renderWithNode({ pid: process.pid, ...graphNode, name: 'a3f9c1d' });
    const plain = renderWithNode({ pid: process.pid, ...graphNode, name: 'renamed' });
    expect(plain).toContain(` G renamed ${pillRight}`);
    expect(plain).not.toContain('a3f9c1d');
  });

  test('shows only the node for a node outside a graph', () => {
    const plain = renderWithNode({ pid: process.pid, node: 'solo', node_icon: 'N', name: 'mine' });
    expect(plain).toContain(` N solo ${pillRight}`);
    expect(plain).not.toContain('mine');
    expect(plain).not.toContain('undefined');
  });
});

describe('role segment counts', () => {
  // Keyed by the parent pid of the script, which is this test process.
  const nodeFile = `/tmp/agent-graph/${process.pid}.json`;
  const cacheFile = `/tmp/statusline-cache/graph-${process.pid}.json`;
  const session = sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' });
  const gossipId = 'FD4qwgQxZTV7s8nfLVGA98pFjtWUr3jV9MFk1A8QxH7gK2ZsoQJnx5ZZTrHksxB2nt';
  const inGraph = (node: string, joinedAt?: number) => ({
    instance: 'i1',
    graph: 'squad',
    hash: 'h1',
    node,
    ...(joinedAt === undefined ? {} : { joined_at: joinedAt }),
  });
  // The meta document and `absent` are keyed by session public key. Each entry
  // here takes its key in `peers` as its nickname unless it names one.
  const keyOf = (name: string) => `key-${name}`;
  const withPeers = (peers: Record<string, object>, absent: string[] = [], state: object = {}) =>
    renderWithMeta(
      {
        ok: true,
        document: Object.fromEntries(
          Object.entries(peers).map(([name, peer]) => [keyOf(name), { nickname: name, ...peer }]),
        ),
        absent: absent.map(keyOf),
      },
      state,
    );

  function renderWithMeta(meta: unknown | null, state: object = {}): string {
    const binDir = fs.mkdtempSync('/tmp/fake-agent-gossip-');
    const metaFile = `${binDir}/meta.json`;
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    // Like the real binary, reject a gossip that is not the id (the name is not valid).
    const body = meta === null ? 'exit 1' : `[ "$4" = "${gossipId}" ] || exit 1\ncat ${metaFile}`;
    fs.writeFileSync(`${binDir}/agent-gossip`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(nodeFile, JSON.stringify({ node: 'worker', node_icon: 'N', graph: 'squad', graph_icon: 'G', name: 'a3f9c1d' }));
    try {
      return withGossipDaemons(
        [
          {
            state: ownedState({
              gossip: gossipId,
              nickname: 'me',
              pubkey: keyOf('me'),
              name: 'fin-lion',
              peer_count: 3,
              ...state,
            }),
          },
        ],
        () => stripAnsi(render(session, { PATH: `${binDir}:${process.env.PATH}`, STATUSLINE_DEBUG_COLS: '400' })),
      );
    } finally {
      fs.rmSync(binDir, { recursive: true });
      fs.rmSync(nodeFile);
      fs.rmSync(cacheFile, { force: true });
    }
  }

  test('counts the agents in the same node and the peers of the graph', () => {
    const plain = withPeers({ me: inGraph('worker'), a: inGraph('advisor'), b: inGraph('advisor') });
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d 3 ${pillRight}`);
  });

  test('does not count a peer that is absent', () => {
    const plain = withPeers(
      { me: inGraph('worker'), a: inGraph('worker'), b: inGraph('advisor') },
      ['a'],
    );
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d 2 ${pillRight}`);
  });

  test('does not count a peer of another graph', () => {
    const plain = withPeers({ me: inGraph('worker'), a: { ...inGraph('worker'), hash: 'h2' } });
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d 1 ${pillRight}`);
  });

  test('shows the position of this peer when the node has more than one peer', () => {
    const plain = withPeers({
      me: inGraph('worker', 20),
      a: inGraph('worker', 10),
      b: inGraph('worker', 30),
    });
    expect(plain).toContain(` N worker 2/3 ${pillRight} G a3f9c1d 3 ${pillRight}`);
  });

  test('closes the hole when a peer before this peer leaves', () => {
    const plain = withPeers(
      { me: inGraph('worker', 30), a: inGraph('worker', 10), b: inGraph('worker', 20) },
      ['b'],
    );
    expect(plain).toContain(` N worker 2/2 ${pillRight} G a3f9c1d 2 ${pillRight}`);
  });

  test('keeps the position when a new peer joins', () => {
    const plain = withPeers({
      me: inGraph('worker', 20),
      a: inGraph('worker', 10),
      b: inGraph('worker', 30),
      c: inGraph('worker', 40),
    });
    expect(plain).toContain(` N worker 2/4 ${pillRight}`);
  });

  test('orders peers with the same join time by nickname', () => {
    const first = withPeers({ me: inGraph('worker', 10), zed: inGraph('worker', 10) });
    expect(first).toContain(` N worker 1/2 ${pillRight}`);
    const second = withPeers({ me: inGraph('worker', 10), ann: inGraph('worker', 10) });
    expect(second).toContain(` N worker 2/2 ${pillRight}`);
  });

  test('orders peers with the same join time by nickname before key', () => {
    // `key-me` sorts before `key-z`, but `ann` sorts before `me`.
    const plain = withPeers({
      me: inGraph('worker', 10),
      z: { ...inGraph('worker', 10), nickname: 'ann' },
    });
    expect(plain).toContain(` N worker 2/2 ${pillRight}`);
  });

  test('counts two peers that share a nickname apart, and orders them by key', () => {
    const peers = {
      me: inGraph('worker', 10),
      other: { ...inGraph('worker', 10), nickname: 'me' },
    };
    expect(withPeers(peers)).toContain(` N worker 1/2 ${pillRight} G a3f9c1d 2 ${pillRight}`);
    // `key-ann` sorts before `key-me`.
    const earlierKey = { me: peers.me, ann: peers.other };
    expect(withPeers(earlierKey)).toContain(` N worker 2/2 ${pillRight} G a3f9c1d 2 ${pillRight}`);
    expect(withPeers(earlierKey, ['ann'])).toContain(` N worker ${pillRight} G a3f9c1d 1 ${pillRight}`);
  });

  test('shows no numbers when the state file has no pubkey', () => {
    // A full entry under the key "": a script that reads it without a pubkey
    // would show counts.
    const plain = renderWithMeta(
      { ok: true, document: { '': { nickname: 'me', ...inGraph('worker') } }, absent: [] },
      { pubkey: undefined },
    );
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d ${pillRight}`);
  });

  test('puts a peer without a join time after the peers with one', () => {
    const plain = withPeers({ me: inGraph('worker'), a: inGraph('worker', 10) });
    expect(plain).toContain(` N worker 2/2 ${pillRight}`);
  });

  test('shows no count for a node with one peer', () => {
    const plain = withPeers({ me: inGraph('worker', 10), a: inGraph('advisor', 20) });
    expect(plain).toContain(` N worker ${pillRight}`);
    expect(plain).not.toContain('1/1');
  });

  test('shows no numbers when agent-gossip fails', () => {
    const plain = renderWithMeta(null);
    expect(plain).toContain(` N worker ${pillRight} G a3f9c1d ${pillRight}`);
  });
});

describe('gossip segment', () => {
  const renderGossip = (daemons: GossipDaemon[]): string =>
    withGossipDaemons(daemons, () =>
      stripAnsi(render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), { STATUSLINE_DEBUG_COLS: '400' })),
    );

  test('shows the nickname in angle brackets and the room with a #', () => {
    const plain = renderGossip([{ state: ownedState({ nickname: 'nick', name: 'room', peer_count: 2 }) }]);
    expect(plain).toContain(' <nick> ');
    expect(plain).toContain(' #room 2 ');
  });

  describe('daemon registry lookup', () => {
    test('reads the state file a record names', () => {
      const plain = renderGossip([
        { state: ownedState({ nickname: 'link-crypt', name: 'knowledge-sync', peer_count: 2 }) },
      ]);
      expect(plain).toContain(' <link-crypt> ');
      expect(plain).toContain(' #knowledge-sync 2 ');
    });

    test('ignores lines after the first JSON object of a record', () => {
      let plain = '';
      const stateDir = fs.mkdtempSync(`${os.tmpdir()}/statusline-test-state-`);
      const stateFile = `${stateDir}/state.json`;
      try {
        fs.writeFileSync(stateFile, JSON.stringify(ownedState({ nickname: 'first-line', name: 'room', peer_count: 1 })));
        plain = renderGossip([
          { record: `${JSON.stringify({ pid: 1, start: 1, mesh: 'm', nickname: 'n', state_file: stateFile })}\ntrailing junk\n` },
        ]);
      } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
      }
      expect(plain).toContain(' <first-line> ');
    });

    test('ignores a record whose state file has another owner_pid or none', () => {
      const plain = renderGossip([
        { state: ownedState({ nickname: 'foreign-nick', name: 'room', owner_pid: 1 }) },
        { state: { nickname: 'ownerless-nick', name: 'room', ready: true, last_updated: Math.floor(Date.now() / 1000) } },
      ]);
      expect(plain).not.toContain('foreign-nick');
      expect(plain).not.toContain('ownerless-nick');
    });

    test('ignores a malformed record, one without a state file, and an unreadable state file', () => {
      const plain = renderGossip([
        { record: 'not json\n' },
        { record: `${JSON.stringify({ pid: 1, start: 1, mesh: 'm', nickname: 'n' })}\n` },
        { state: 'not json either' },
        { state: ownedState({ nickname: 'good-nick', name: 'room', peer_count: 4 }) },
      ]);
      expect(plain).toContain(' <good-nick> ');
      expect(plain).toContain(' #room 4 ');
    });

    test('prefers the freshest of two owned state files', () => {
      const now = Math.floor(Date.now() / 1000);
      const stale = { state: ownedState({ nickname: 'old-nick', name: 'old-room', last_updated: now - 60 }) };
      const fresh = { state: ownedState({ nickname: 'new-nick', name: 'new-room', last_updated: now }) };
      for (const daemons of [[stale, fresh], [fresh, stale]]) {
        const plain = renderGossip(daemons);
        expect(plain).toContain(' <new-nick> ');
        expect(plain).not.toContain('old-nick');
      }
    });
  });
});

describe('segment order', () => {
  test('puts the node pill first, then the gossip pill, then the model', () => {
    const nodeFile = `/tmp/agent-graph/${process.pid}.json`;
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(nodeFile, JSON.stringify({ node: 'worker', node_icon: 'R', graph: 'dev-team', graph_icon: 'P' }));
    let plain: string;
    try {
      plain = withGossipDaemons([{ state: ownedState({ nickname: 'nick', name: 'room', peer_count: 2 }) }], () =>
        stripAnsi(render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), { STATUSLINE_DEBUG_COLS: '400' })),
      );
    } finally {
      fs.rmSync(nodeFile);
    }
    const gossipAt = plain.indexOf(' #room 2 ');
    const nodeAt = plain.indexOf(' R worker ');
    const modelAt = plain.indexOf(`${brainIcon} Opus 5.5`);
    expect(nodeAt).toBeGreaterThanOrEqual(0);
    expect(gossipAt).toBeGreaterThan(nodeAt);
    expect(modelAt).toBeGreaterThan(gossipAt);
  });

  test('puts the node pill first without a gossip', () => {
    const nodeFile = `/tmp/agent-graph/${process.pid}.json`;
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(nodeFile, JSON.stringify({ node: 'worker', node_icon: 'R' }));
    let plain: string;
    try {
      plain = stripAnsi(render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), { STATUSLINE_DEBUG_COLS: '400' }));
    } finally {
      fs.rmSync(nodeFile);
    }
    const nodeAt = plain.indexOf(' R worker ');
    const modelAt = plain.indexOf(`${brainIcon} Opus 5.5`);
    expect(nodeAt).toBeGreaterThanOrEqual(0);
    expect(modelAt).toBeGreaterThan(nodeAt);
  });
});

describe('fitting to the terminal width', () => {
  // One render per width, read back through the STATUSLINE_DEBUG record, which
  // carries what was shown in full, what lost its right half, and what dropped.
  type SegmentWidths = { name: string; width: number; collapsed_width: number };
  type FitRecord = {
    cols: number;
    total: number;
    included: string[];
    collapsed: string[];
    dropped: string[];
    segs: SegmentWidths[];
  };
  type Fit = { plain: string; record: FitRecord };

  const rateSession = (fiveHour: number) => ({
    model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
    context_window: { used_percentage: 42 },
    workspace: { current_dir: '/Users/x/proj' },
    rate_limits: { five_hour: { used_percentage: fiveHour }, seven_day: { used_percentage: 12 } },
  });

  // A fake agent-gossip that always fails, so the role pill's graph counts
  // never reach a real daemon (and never add a spawn's latency to a sweep).
  const fakeBinDir = fs.mkdtempSync(`${os.tmpdir()}/statusline-fit-bin-`);
  fs.writeFileSync(`${fakeBinDir}/agent-gossip`, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const fakePath = `${fakeBinDir}:${process.env.PATH ?? ''}`;
  afterAll(() => fs.rmSync(fakeBinDir, { recursive: true, force: true }));

  function fitAt(cols: number, session: unknown = rateSession(30)): Fit {
    const logDir = fs.mkdtempSync(`${os.tmpdir()}/statusline-fit-`);
    const logPath = `${logDir}/log.jsonl`;
    try {
      const plain = stripAnsi(
        render(session, {
          PATH: fakePath,
          STATUSLINE_DEBUG_COLS: String(cols),
          STATUSLINE_DEBUG: '1',
          STATUSLINE_DEBUG_LOG: logPath,
        }),
      ).replace(/\n$/, '');
      const record = JSON.parse(fs.readFileSync(logPath, 'utf8').trim()) as FitRecord;
      return { plain, record };
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  }

  // Every two-tone pill on one line: role (node + graph), gossip, model, rate,
  // plus the one-tone dir and git. Priority order is role, gossip, model, dir,
  // rate, git. The gossip state is stamped in the future so it stays "alive"
  // for the whole sweep, which takes longer than the 30s staleness window.
  const nodeFile = `/tmp/agent-graph/${process.pid}.json`;
  function withFullLine<T>(run: () => T, node: Record<string, unknown> = {}): T {
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(
      nodeFile,
      JSON.stringify({ pid: process.pid, node: 'worker', node_icon: 'N', graph: 'dev-team', graph_icon: 'G', name: 'inst42', ...node }),
    );
    try {
      return withGossipDaemons(
        [{ state: ownedState({ gossip: 'G1', nickname: 'nick', name: 'room', peer_count: 3, last_updated: Math.floor(Date.now() / 1000) + 3600 }) }],
        run,
      );
    } finally {
      fs.rmSync(nodeFile, { force: true });
    }
  }

  const MAX_COLS = 150;
  const sweep = new Map<number, Fit>();
  let sweepDone = false;
  function fullSweep(): Map<number, Fit> {
    if (!sweepDone) {
      withFullLine(() => {
        for (let cols = MAX_COLS; cols >= 1; cols--) sweep.set(cols, fitAt(cols));
      });
      sweepDone = true;
    }
    return sweep;
  }
  const widthsOf = (record: FitRecord) => new Map(record.segs.map((s) => [s.name, s]));
  const isTwoTone = (s: SegmentWidths) => s.width !== s.collapsed_width;
  const expandedCount = (record: FitRecord) => record.included.length - record.collapsed.length;
  const SWEEP_TIMEOUT = 120_000;

  describe('rate pill', () => {
    test('puts 7d on the left and 5h on the right', () => {
      const { plain } = fitAt(400);
      expect(plain).toContain(` 7d 12% ${pillRight}`);
      expect(plain.indexOf(' 5h 30% ')).toBeGreaterThan(plain.indexOf(' 7d 12% '));
    });

    test('never draws the 5h half at 0%', () => {
      const { plain, record } = fitAt(400, rateSession(0));
      expect(plain).toContain(` 7d 12% ${pillRight}`);
      expect(plain).not.toContain('5h');
      expect(isTwoTone(widthsOf(record).get('rate')!)).toBe(false);
    });

    test('still draws 5h at 1%', () => {
      expect(fitAt(400, rateSession(1)).plain).toContain(' 5h 1% ');
    });

    test('a one-tone rate pill (5h at 0%) is never reported as collapsed', () => {
      for (const cols of [60, 50, 45, 40]) {
        expect(fitAt(cols, rateSession(0)).record.collapsed).not.toContain('rate');
      }
    });

    test('collapsing keeps 7d and closes the pill right after it', () => {
      const full = fitAt(400).record;
      const gutter = 400 - full.cols;
      const rate = widthsOf(full).get('rate')!;
      expect(rate.width - rate.collapsed_width).toBeGreaterThan(1);
      // One column short of the full line: only the lowest-priority right half goes.
      const { plain, record } = fitAt(full.total + gutter - 1);
      expect(record.dropped).toEqual([]);
      expect(record.collapsed).toEqual(['rate']);
      expect(plain).toContain(` 7d 12% ${pillRight}`);
      expect(plain).not.toContain('5h');
      expect(plain).toContain(' 42% ');
    });
  });

  describe('when everything fits', () => {
    test('shows every segment in full', () => {
      const { plain, record } = fitAt(400);
      expect(record.collapsed).toEqual([]);
      expect(record.dropped).toEqual([]);
      expect(plain).toContain(' 42% ');
      expect(plain).toContain(' 5h 30% ');
    });

    test('fits exactly at the full width, and loses a right half one column below', () => {
      const full = fitAt(400).record;
      const gutter = 400 - full.cols;
      const exact = fitAt(full.total + gutter).record;
      expect(exact.collapsed).toEqual([]);
      expect(exact.dropped).toEqual([]);
      expect(exact.total).toBe(full.total);
      expect(fitAt(full.total + gutter - 1).record.collapsed.length).toBeGreaterThan(0);
    });
  });

  describe('with role, gossip, model, rate, dir and git on one line', () => {
    test('the widest render shows every half', () => {
      const { plain, record } = fullSweep().get(MAX_COLS)!;
      expect(record.included).toEqual(['role', 'gossip', 'model', 'dir', 'rate', 'git']);
      expect(record.collapsed).toEqual([]);
      expect(plain).toContain(` N worker ${pillRight} G inst42 ${pillRight}`);
      expect(plain).toContain('<nick>');
      expect(plain).toContain('#room 3');
    }, SWEEP_TIMEOUT);

    test('never overflows once more than the first segment is shown', () => {
      for (const { record } of fullSweep().values()) {
        if (record.included.length > 1) expect(record.total).toBeLessThanOrEqual(record.cols);
      }
    }, SWEEP_TIMEOUT);

    test('the collapsed segments are always the lowest-priority two-tone ones shown', () => {
      for (const { record } of fullSweep().values()) {
        const widths = widthsOf(record);
        const twoTone = record.included.filter((n) => isTwoTone(widths.get(n)!));
        expect(record.collapsed).toEqual(twoTone.slice(twoTone.length - record.collapsed.length));
      }
    }, SWEEP_TIMEOUT);

    test('one-tone segments (dir, git) are never reported as collapsed', () => {
      for (const { record } of fullSweep().values()) {
        expect(record.collapsed).not.toContain('dir');
        expect(record.collapsed).not.toContain('git');
      }
    }, SWEEP_TIMEOUT);

    test('right halves go lowest priority first: rate, model, gossip, role', () => {
      const firstCollapsed: string[] = [];
      for (let cols = MAX_COLS; cols >= 1; cols--) {
        for (const name of fullSweep().get(cols)!.record.collapsed) {
          if (!firstCollapsed.includes(name)) firstCollapsed.push(name);
        }
      }
      expect(firstCollapsed).toEqual(['rate', 'model', 'gossip', 'role']);
    }, SWEEP_TIMEOUT);

    test('a segment drops only when even the fully collapsed line would overflow', () => {
      let drops = 0;
      for (const { record } of fullSweep().values()) {
        if (record.dropped.length === 0) continue;
        drops++;
        const widths = widthsOf(record);
        const collapsedLine =
          record.included.reduce((sum, n) => sum + widths.get(n)!.collapsed_width, 0) + record.included.length - 1;
        expect(collapsedLine + 1 + widths.get(record.dropped[0])!.collapsed_width).toBeGreaterThan(record.cols);
      }
      expect(drops).toBeGreaterThan(0);
    }, SWEEP_TIMEOUT);

    test('segments drop from the lowest priority up, and stay dropped as the line narrows', () => {
      const order = ['role', 'gossip', 'model', 'dir', 'rate', 'git'];
      let previous = order.length;
      for (let cols = MAX_COLS; cols >= 1; cols--) {
        const { record } = fullSweep().get(cols)!;
        expect(record.included).toEqual(order.slice(0, record.included.length));
        expect(record.dropped).toEqual(order.slice(record.included.length));
        expect(record.included.length).toBeLessThanOrEqual(previous);
        previous = record.included.length;
      }
    }, SWEEP_TIMEOUT);

    test('with the same segments shown, a narrower line never shows more right halves', () => {
      for (let cols = MAX_COLS; cols > 1; cols--) {
        const wide = fullSweep().get(cols)!.record;
        const narrow = fullSweep().get(cols - 1)!.record;
        if (narrow.included.length === wide.included.length) {
          expect(expandedCount(narrow)).toBeLessThanOrEqual(expandedCount(wide));
        }
      }
    }, SWEEP_TIMEOUT);

    test('the space freed by a dropped segment brings right halves back', () => {
      let regained = 0;
      for (let cols = MAX_COLS; cols > 1; cols--) {
        const wide = fullSweep().get(cols)!.record;
        const narrow = fullSweep().get(cols - 1)!.record;
        if (narrow.dropped.length > wide.dropped.length && narrow.collapsed.length < wide.collapsed.length) regained++;
      }
      expect(regained).toBeGreaterThan(0);
    }, SWEEP_TIMEOUT);

    test('a collapsed role pill keeps the node and hides the graph', () => {
      const fit = [...fullSweep().values()].find(
        (f) => f.record.collapsed.includes('role') && f.record.included.length > 1,
      )!;
      expect(fit).toBeDefined();
      expect(fit.plain).toContain(` N worker ${pillRight}`);
      expect(fit.plain).not.toContain('inst42');
    }, SWEEP_TIMEOUT);

    test('a collapsed gossip pill keeps the nickname and hides the room', () => {
      const fit = [...fullSweep().values()].find((f) => f.record.collapsed.includes('gossip'))!;
      expect(fit).toBeDefined();
      expect(fit.plain).toContain(`<nick> ${pillRight}`);
      expect(fit.plain).not.toContain('#room');
    }, SWEEP_TIMEOUT);

    test('a collapsed model pill keeps the name and hides the context %', () => {
      const fit = [...fullSweep().values()].find((f) => f.record.collapsed.includes('model'))!;
      expect(fit).toBeDefined();
      expect(fit.plain).toContain(`Opus 5.5 ${pillRight}`);
      expect(fit.plain).not.toContain('42%');
    }, SWEEP_TIMEOUT);

    test('pills are separated by exactly one space at every width', () => {
      for (const { plain, record } of fullSweep().values()) {
        expect(plain).not.toContain(`${pillRight}  `);
        expect(plain.startsWith(' ')).toBe(false);
        expect(plain.endsWith(' ')).toBe(false);
        // The printed line is as wide as the record says.
        expect([...plain].length).toBe(record.total);
      }
    }, SWEEP_TIMEOUT);

    test('at the narrowest width only the first segment is left, collapsed', () => {
      const { plain, record } = fullSweep().get(1)!;
      expect(record.included).toEqual(['role']);
      expect(record.collapsed).toEqual(['role']);
      expect(record.dropped).toEqual(['gossip', 'model', 'dir', 'rate', 'git']);
      expect(plain).toContain(` N worker ${pillRight}`);
    }, SWEEP_TIMEOUT);

    test('a node outside a graph is one-tone and is never reported as collapsed', () => {
      withFullLine(
        () => {
          for (const cols of [MAX_COLS, 60, 30, 1]) {
            expect(fitAt(cols).record.collapsed).not.toContain('role');
          }
        },
        { graph: undefined, name: undefined },
      );
    }, SWEEP_TIMEOUT);
  });

  test('debug record reports a collapsed width no wider than the full width', () => {
    for (const seg of fitAt(400).record.segs) {
      expect(seg.collapsed_width).toBeLessThanOrEqual(seg.width);
    }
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
    withGossipDaemons([{ state: ownedState(fields) }], () =>
      stripAnsi(
        render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), {
          STATUSLINE_DEBUG_COLS: '400',
        }),
      ),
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
