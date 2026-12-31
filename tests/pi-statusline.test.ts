// Unit tests for the pi statusline model segment. pi hands the extension a
// context whose getContextUsage() may report percent/tokens as null (right
// after a compaction, until the next LLM response) or return undefined.
import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { buildGossipSegment, buildModelSegment } from '../src/pi-statusline.ts';

const RED_FG = '\x1b[38;2;247;118;142m';

function segment(usage: unknown): string {
  const ctx = {
    model: { id: 'anthropic/claude-sonnet-5-5' },
    getContextUsage: () => usage,
  };
  return buildModelSegment(ctx as never);
}

describe('buildModelSegment', () => {
  test('shows the percentage when known', () => {
    expect(segment({ tokens: 500, contextWindow: 1000, percent: 50 })).toContain(' 50% ');
  });

  test('shows ?% and does not throw when percent and tokens are null', () => {
    const out = segment({ tokens: null, contextWindow: 200000, percent: null });
    expect(out).toContain(' ?% ');
    expect(out).toContain('claude-sonnet-5-5');
  });

  test('never colors red when percent is unknown', () => {
    expect(segment({ tokens: null, contextWindow: 200000, percent: null })).not.toContain(RED_FG);
  });

  test('colors red above 90%', () => {
    expect(segment({ tokens: 950, contextWindow: 1000, percent: 95 })).toContain(RED_FG);
  });

  test('renders only the model pill when usage is undefined', () => {
    const out = segment(undefined);
    expect(out).toContain('claude-sonnet-5-5');
    expect(out).not.toContain('%');
  });
});

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

// The state file is found through the daemon registry. These tests write into
// the live registry, so each record gets a unique name and is removed with its
// state file afterwards.
const gossipLocksDir = `/tmp/agent-gossip-${process.getuid!()}/locks`;
function withGossipState<T>(state: Record<string, unknown>, run: () => T): T {
  const stateDir = fs.mkdtempSync(`${os.tmpdir()}/statusline-test-state-`);
  const lockFile = `${gossipLocksDir}/statusline-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.lock`;
  const stateFile = `${stateDir}/state.json`;
  try {
    fs.mkdirSync(gossipLocksDir, { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ ready: true, owner_pid: process.pid, last_updated: Math.floor(Date.now() / 1000), ...state }),
    );
    const record = { pid: 1, start: 1, mesh: 'test-mesh', nickname: 'test', state_file: stateFile };
    fs.writeFileSync(lockFile, `${JSON.stringify(record)}\n`);
    return run();
  } finally {
    fs.rmSync(lockFile, { force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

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
  // The segment is built in this process, which stands for the pi process.
  const renderRoom = (fields: Record<string, unknown>) =>
    withGossipState(fields, () => stripAnsi(buildGossipSegment() ?? ''));

  const plainWith = (fields: Record<string, unknown>) =>
    renderRoom({ nickname: 'me', name: 'fin-lion', peer_count: 3, ...fields });

  test.each(roomIconCases)('%s', (_label, fields, icon) => {
    const plain = plainWith(fields);
    expect(plain).toContain(` ${icon} #fin-lion 3 `);
    // The icon changes; the width of the line does not.
    expect(Array.from(plain)).toHaveLength(Array.from(plainWith({})).length);
  });
});
