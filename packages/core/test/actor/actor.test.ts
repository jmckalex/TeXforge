// The actor loop (actor/actor.ts): a kick while a step runs is not lost.
import { describe, expect, it } from 'vitest';
import { Actor } from '../../src/actor/actor.ts';
import type { StepResult } from '../../src/conductor/conductor.ts';

const clock = { now: () => Date.now() } as never;

describe('Actor', () => {
  it('a kick during a step that reports nothing to do makes the loop step again', async () => {
    // A queue the step looks at before it awaits: a message that arrives during the await is
    // not seen by that step, which reports not busy.
    const queue: string[] = [];
    const seen: string[] = [];
    let release!: () => void;
    let steps = 0;
    const actor = new Actor(async (): Promise<StepResult> => {
      steps++;
      const taken = queue.splice(0);
      seen.push(...taken);
      if (steps === 1) await new Promise<void>((r) => (release = r));
      return { busy: false } as StepResult;
    }, clock);
    actor.kick();
    await new Promise((r) => setImmediate(r));
    expect(steps).toBe(1);
    // The message arrives, and is kicked for, while the first step is still running.
    queue.push('export');
    actor.kick();
    release();
    await actor.idle();
    expect(seen).toEqual(['export']);
    expect(steps).toBe(2);
    actor.dispose();
  });

  it('without a kick, a step that reports nothing to do leaves the loop idle', async () => {
    let steps = 0;
    const actor = new Actor(async (): Promise<StepResult> => {
      steps++;
      return { busy: false } as StepResult;
    }, clock);
    actor.kick();
    await new Promise((r) => setImmediate(r));
    await actor.idle();
    await new Promise((r) => setTimeout(r, 20));
    expect(steps).toBe(1);
    actor.dispose();
  });
});
