// Black-box tests for the Cursor Agent CLI statusline: spawn the real script
// with a session payload on stdin, then assert on what it renders.
import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';

const SCRIPT = new URL('../src/cursor-statusline.ts', import.meta.url).pathname;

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
  // The script's parent is this test process, so its "cursor-agent PID" is ours.
  const renderRoom = (fields: Record<string, unknown>) =>
    withGossipState(fields, () => {
      const result = Bun.spawnSync(['bun', 'run', SCRIPT], {
        stdin: Buffer.from(JSON.stringify({ workspace: { current_dir: '/tmp' }, render_width_chars: 400 })),
        env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
        stderr: 'pipe',
      });
      if (result.exitCode !== 0) throw new Error(result.stderr.toString());
      return stripAnsi(result.stdout.toString());
    });

  const plainWith = (fields: Record<string, unknown>) =>
    renderRoom({ nickname: 'me', name: 'fin-lion', peer_count: 3, ...fields });

  test.each(roomIconCases)('%s', (_label, fields, icon) => {
    const plain = plainWith(fields);
    expect(plain).toContain(` ${icon} #fin-lion 3 `);
    // The icon changes; the width of the line does not.
    expect(Array.from(plain)).toHaveLength(Array.from(plainWith({})).length);
  });
});
