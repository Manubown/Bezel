import { describe, expect, it } from 'vitest';
import { HELP_AFTER_MS, describeDropping, describeJoin } from '../src/join';

const BEFORE = 14999;
const AFTER = 15000;
const CHECK = 'Check that the first phone shows REZV, and keep its screen on.';
const HOTSPOT = 'An iPhone hotspot often fails: use the same Wi-Fi on every phone, or mobile data on every phone.';

describe('What a joining phone says (spec D7)', () => {
  it('the help card comes after 15 s', () => {
    expect(HELP_AFTER_MS).toBe(15000);
  });

  it('searching, never in: "Finding table REZV…"; after 15 s the card says the table was not found yet', () => {
    expect(describeJoin({ code: 'REZV', status: 'searching', waited: BEFORE, wasIn: false })).toEqual({
      line: 'Finding table REZV…',
      detail: 'keep the first phone’s screen on',
      makers: 'looking for the host',
      help: undefined,
    });
    expect(describeJoin({ code: 'REZV', status: 'searching', waited: AFTER, wasIn: false })?.help).toEqual({
      headline: 'Table REZV not found yet',
      advice: [CHECK, HOTSPOT],
    });
  });

  it('found the table but not in yet, while syncing or after a failed attempt: "Connecting…"; after 15 s the card says it is still connecting', () => {
    expect(describeJoin({ code: 'REZV', status: 'syncing', waited: BEFORE, wasIn: false })).toEqual({
      line: 'Connecting…',
      detail: '',
      makers: 'syncing clocks · measuring the offset to the host',
      help: undefined,
    });
    expect(describeJoin({ code: 'REZV', status: 'reconnecting', waited: BEFORE, wasIn: false })).toEqual({
      line: 'Connecting…',
      detail: '',
      makers: 'reconnecting to the host · the connection dropped',
      help: undefined,
    });
    for (const status of ['syncing', 'reconnecting'] as const) {
      expect(describeJoin({ code: 'REZV', status, waited: AFTER, wasIn: false })?.help).toEqual({
        headline: 'Still connecting to table REZV',
        advice: [CHECK, HOTSPOT],
      });
    }
  });

  it('holds the help card back while a result card is on show, and shows it once that card is closed', () => {
    // The 30 s grace of a Match ran out: the Match closed with "Connection lost", and the first phone is still not back.
    const lost = { code: 'REZV', status: 'reconnecting', waited: 31000, wasIn: true } as const;
    expect(describeJoin({ ...lost, resultCard: true })).toMatchObject({ line: 'Lost the table. Reconnecting…', help: undefined });
    expect(describeJoin({ ...lost, resultCard: false })?.help?.headline).toBe('Still reconnecting to table REZV');
  });

  it('in the table: nothing, before and after 15 s (the lobby speaks)', () => {
    for (const wasIn of [false, true]) {
      expect(describeJoin({ code: 'REZV', status: 'ready', waited: BEFORE, wasIn })).toBeUndefined();
      expect(describeJoin({ code: 'REZV', status: 'ready', waited: AFTER, wasIn })).toBeUndefined();
    }
  });

  it('was in and lost the table: "Lost the table. Reconnecting…" through every attempt; after 15 s of it the card says it is still reconnecting', () => {
    for (const status of ['reconnecting', 'syncing', 'searching'] as const) {
      const view = describeJoin({ code: 'REZV', status, waited: BEFORE, wasIn: true });
      expect(view).toMatchObject({ line: 'Lost the table. Reconnecting…', detail: '', help: undefined });
      expect(describeJoin({ code: 'REZV', status, waited: AFTER, wasIn: true })?.help).toEqual({
        headline: 'Still reconnecting to table REZV',
        advice: [CHECK, HOTSPOT],
      });
    }
    expect(describeJoin({ code: 'REZV', status: 'reconnecting', waited: BEFORE, wasIn: true })?.makers).toBe('reconnecting to the host · the connection dropped');
  });

  it('the Session ended (its connection cannot be made again): "Lost the table", scan the code again; never the help card', () => {
    for (const wasIn of [false, true]) {
      for (const waited of [BEFORE, AFTER]) {
        expect(describeJoin({ code: 'REZV', status: 'ended', waited, wasIn })).toEqual({
          line: 'Lost the table',
          detail: 'scan the first phone’s code again',
          makers: 'the Session ended · this connection cannot be made again',
          help: undefined,
        });
      }
    }
  });
});

describe('The first phone’s advice when one phone keeps dropping (spec D7)', () => {
  it('says which phone and what usually helps; the count is a maker’s figure', () => {
    expect(describeDropping('iPhone', 3)).toEqual({
      line: 'iPhone keeps losing its connection. ' + HOTSPOT,
      makers: '3 connections in a row ended within 15 s',
    });
  });
});
