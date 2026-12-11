// Unit tests for the pi statusline model segment. pi hands the extension a
// context whose getContextUsage() may report percent/tokens as null (right
// after a compaction, until the next LLM response) or return undefined.
import { describe, expect, test } from 'bun:test';
import { buildModelSegment } from '../src/pi-statusline.ts';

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
