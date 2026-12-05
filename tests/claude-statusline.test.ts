// Black-box tests for the Claude Code statusline: spawn the real script with a
// controlled env and a session payload on stdin, then assert on what it renders.
// The env must be controlled explicitly because the model-name resolution reads
// ANTHROPIC_DEFAULT_* — inheriting the developer's own Bedrock config would make
// these results depend on whose machine they run on.
import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';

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
      return stripAnsi(render(session));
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
  const gossipDir = `/tmp/agent-gossip-${process.getuid!()}/sessions`;
  const gossipFile = `${gossipDir}/${process.pid}.json`;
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
  const withPeers = (peers: Record<string, unknown>, absent: string[] = []) =>
    renderWithMeta({ ok: true, document: { peers }, absent });

  function renderWithMeta(meta: unknown | null): string {
    const binDir = fs.mkdtempSync('/tmp/fake-agent-gossip-');
    const metaFile = `${binDir}/meta.json`;
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    // Like the real binary, reject a gossip that is not the id (the name is not valid).
    const body = meta === null ? 'exit 1' : `[ "$4" = "${gossipId}" ] || exit 1\ncat ${metaFile}`;
    fs.writeFileSync(`${binDir}/agent-gossip`, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    fs.mkdirSync(gossipDir, { recursive: true });
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(
      gossipFile,
      JSON.stringify({ gossip: gossipId, nickname: 'me', name: 'fin-lion', peer_count: 3, ready: true, last_updated: Math.floor(Date.now() / 1000) }),
    );
    fs.writeFileSync(nodeFile, JSON.stringify({ node: 'worker', node_icon: 'N', graph: 'squad', graph_icon: 'G', name: 'a3f9c1d' }));
    try {
      return stripAnsi(render(session, { PATH: `${binDir}:${process.env.PATH}`, STATUSLINE_DEBUG_COLS: '400' }));
    } finally {
      fs.rmSync(binDir, { recursive: true });
      fs.rmSync(gossipFile);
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
  const sessionsDir = `/tmp/agent-gossip-${process.getuid!()}/sessions`;
  const gossipFile = `${sessionsDir}/${process.pid}.json`;

  test('shows the nickname in angle brackets and the room with a #', () => {
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      gossipFile,
      JSON.stringify({ nickname: 'nick', name: 'room', peer_count: 2, ready: true, last_updated: Math.floor(Date.now() / 1000) }),
    );
    let plain: string;
    try {
      plain = stripAnsi(render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), { STATUSLINE_DEBUG_COLS: '400' }));
    } finally {
      fs.rmSync(gossipFile);
    }
    expect(plain).toContain(' <nick> ');
    expect(plain).toContain(' #room 2 ');
  });

  test('reads <pid>-<start>.json session files and prefers the freshest over a stale sibling', () => {
    const staleFile = `${sessionsDir}/${process.pid}-1000.json`;
    const liveFile = `${sessionsDir}/${process.pid}-2000.json`;
    const stderrFile = `${sessionsDir}/${process.pid}-2000.stderr`;
    const lookalikeFile = `${sessionsDir}/${process.pid}0-9999.json`;
    const now = Math.floor(Date.now() / 1000);
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      staleFile,
      JSON.stringify({ nickname: 'old-nick', name: 'old-room', peer_count: 1, ready: true, last_updated: now - 120 }),
    );
    fs.writeFileSync(
      liveFile,
      JSON.stringify({ nickname: 'live-nick', name: 'live-room', peer_count: 3, ready: true, last_updated: now }),
    );
    fs.writeFileSync(stderrFile, 'not json');
    fs.writeFileSync(
      lookalikeFile,
      JSON.stringify({ nickname: 'other-nick', name: 'other-room', peer_count: 9, ready: true, last_updated: now + 10 }),
    );
    let plain: string;
    try {
      plain = stripAnsi(render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), { STATUSLINE_DEBUG_COLS: '400' }));
    } finally {
      fs.rmSync(staleFile, { force: true });
      fs.rmSync(liveFile, { force: true });
      fs.rmSync(stderrFile, { force: true });
      fs.rmSync(lookalikeFile, { force: true });
    }
    expect(plain).toContain(' <live-nick> ');
    expect(plain).toContain(' #live-room 3 ');
    expect(plain).not.toContain('old-nick');
    expect(plain).not.toContain('other-nick');
  });

  describe('MCP plugin session files', () => {
    const mcpDir = `/tmp/agent-gossip-${process.getuid!()}/mcp-sessions`;
    const uuid = '81247078-2d8a-402b-aec5-26dfddbe709b';
    const pid = process.pid;
    const state = (nickname: string, name: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({
        nickname,
        name,
        peer_count: 2,
        ready: true,
        owner_pid: pid,
        last_updated: Math.floor(Date.now() / 1000),
        ...extra,
      });
    const renderWith = (files: Record<string, string>): string => {
      fs.mkdirSync(mcpDir, { recursive: true });
      fs.mkdirSync(sessionsDir, { recursive: true });
      for (const [path, body] of Object.entries(files)) fs.writeFileSync(path, body);
      try {
        return stripAnsi(render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), { STATUSLINE_DEBUG_COLS: '400' }));
      } finally {
        for (const path of Object.keys(files)) fs.rmSync(path, { force: true });
      }
    };

    test('reads p<pid>_<start>-m<mcpPid>_<start>-<uuid>.json', () => {
      const plain = renderWith({
        [`${mcpDir}/p${pid}_1000-m1_2000-${uuid}.json`]: state('link-crypt', 'knowledge-sync'),
      });
      expect(plain).toContain(' <link-crypt> ');
      expect(plain).toContain(' #knowledge-sync 2 ');
    });

    test('reads the older p<pid>-<uuid>.json form', () => {
      const plain = renderWith({ [`${mcpDir}/p${pid}-${uuid}.json`]: state('old-form', 'room') });
      expect(plain).toContain(' <old-form> ');
    });

    test('ignores non-json siblings, lookalike pids and a foreign owner_pid', () => {
      const plain = renderWith({
        [`${mcpDir}/p${pid}_1000-m1_2000-${uuid}.key`]: state('key-nick', 'room'),
        [`${mcpDir}/p${pid}_1000-m1_2000-${uuid}.run`]: 'not json',
        [`${mcpDir}/p${pid}0_1000-m1_2000-${uuid}.json`]: state('lookalike-nick', 'room'),
        [`${mcpDir}/p${pid}_3000-m1_4000-${uuid}.json`]: state('foreign-nick', 'room', { owner_pid: 1 }),
      });
      expect(plain).not.toContain('key-nick');
      expect(plain).not.toContain('lookalike-nick');
      expect(plain).not.toContain('foreign-nick');
    });

    test('prefers the freshest file across sessions/ and mcp-sessions/', () => {
      const now = Math.floor(Date.now() / 1000);
      const mcpFresh = renderWith({
        [`${sessionsDir}/${pid}-1000.json`]: state('cli-nick', 'cli-room', { last_updated: now - 60 }),
        [`${mcpDir}/p${pid}_1000-m1_2000-${uuid}.json`]: state('mcp-nick', 'mcp-room', { last_updated: now }),
      });
      expect(mcpFresh).toContain(' <mcp-nick> ');
      expect(mcpFresh).not.toContain('cli-nick');

      const cliFresh = renderWith({
        [`${sessionsDir}/${pid}-1000.json`]: state('cli-nick', 'cli-room', { last_updated: now }),
        [`${mcpDir}/p${pid}_1000-m1_2000-${uuid}.json`]: state('mcp-nick', 'mcp-room', { last_updated: now - 60 }),
      });
      expect(cliFresh).toContain(' <cli-nick> ');
      expect(cliFresh).not.toContain('mcp-nick');
    });
  });
});

describe('segment order', () => {
  test('puts the node pill first, then the gossip pill, then the model', () => {
    const gossipFile = `/tmp/agent-gossip-${process.getuid!()}/sessions/${process.pid}.json`;
    const nodeFile = `/tmp/agent-graph/${process.pid}.json`;
    fs.mkdirSync(`/tmp/agent-gossip-${process.getuid!()}/sessions`, { recursive: true });
    fs.mkdirSync('/tmp/agent-graph', { recursive: true });
    fs.writeFileSync(
      gossipFile,
      JSON.stringify({ nickname: 'nick', name: 'room', peer_count: 2, ready: true, last_updated: Math.floor(Date.now() / 1000) }),
    );
    fs.writeFileSync(nodeFile, JSON.stringify({ node: 'worker', node_icon: 'R', graph: 'dev-team', graph_icon: 'P' }));
    let plain: string;
    try {
      plain = stripAnsi(render(sessionWith({ id: 'claude-opus-5-5', display_name: 'Opus 5.5' }), { STATUSLINE_DEBUG_COLS: '400' }));
    } finally {
      fs.rmSync(gossipFile);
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
