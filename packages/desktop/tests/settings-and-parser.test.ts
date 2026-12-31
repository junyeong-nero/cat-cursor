import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => '/tmp/cat-cursor-test',
    getPath: () => '/tmp/cat-cursor-userdata',
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  },
  shell: {
    openExternal: vi.fn(async () => undefined),
  },
  systemPreferences: {
    isTrustedAccessibilityClient: () => false,
  },
}));

import { ACCESSORY_IDS, COAT_IDS, DEFAULT_SETTINGS, sanitizeSettings } from '../src/settings';
import { parseHelperLine } from '../src/native-hook';

describe('sanitizeSettings', () => {
  it('returns default settings for null, undefined, primitives, and empty objects', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('invalid')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(42)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('returns a fresh copy instead of mutating DEFAULT_SETTINGS', () => {
    const result = sanitizeSettings({});
    expect(result).not.toBe(DEFAULT_SETTINGS);
  });

  it('clamps scale to [0.25, 2.5] and falls back for non-finite values', () => {
    expect(sanitizeSettings({ scale: 0.1 }).scale).toBe(0.25);
    expect(sanitizeSettings({ scale: 0.25 }).scale).toBe(0.25);
    expect(sanitizeSettings({ scale: 0.5 }).scale).toBe(0.5);
    expect(sanitizeSettings({ scale: 1.4 }).scale).toBe(1.4);
    expect(sanitizeSettings({ scale: 5.0 }).scale).toBe(2.5);
    expect(sanitizeSettings({ scale: Number.NaN }).scale).toBe(DEFAULT_SETTINGS.scale);
    expect(sanitizeSettings({ scale: Number.POSITIVE_INFINITY }).scale).toBe(
      DEFAULT_SETTINGS.scale,
    );
    expect(sanitizeSettings({ scale: '1.2' }).scale).toBe(DEFAULT_SETTINGS.scale);
  });

  it('clamps volume to [0, 1] and falls back for non-finite values', () => {
    expect(sanitizeSettings({ volume: -0.5 }).volume).toBe(0);
    expect(sanitizeSettings({ volume: 0 }).volume).toBe(0);
    expect(sanitizeSettings({ volume: 0.7 }).volume).toBe(0.7);
    expect(sanitizeSettings({ volume: 2.5 }).volume).toBe(1);
    expect(sanitizeSettings({ volume: Number.NaN }).volume).toBe(DEFAULT_SETTINGS.volume);
    expect(sanitizeSettings({ volume: Number.NEGATIVE_INFINITY }).volume).toBe(
      DEFAULT_SETTINGS.volume,
    );
    expect(sanitizeSettings({ volume: 'loud' }).volume).toBe(DEFAULT_SETTINGS.volume);
  });

  it('accepts all 16 valid coats and falls back to default on invalid coats', () => {
    const expectedCoats = [
      'black',
      'orange',
      'tuxedo',
      'calico',
      'siamese',
      'white',
      'greyTabby',
      'british',
      'ghost',
      'capybara',
      'shiba',
      'corgi',
      'panda',
      'bunny',
      'duck',
      'redPanda',
    ];
    expect(COAT_IDS).toEqual(expectedCoats);

    for (const coat of COAT_IDS) {
      expect(sanitizeSettings({ coat }).coat).toBe(coat);
    }

    expect(sanitizeSettings({ coat: 'tabby' }).coat).toBe(DEFAULT_SETTINGS.coat);
    expect(sanitizeSettings({ coat: '' }).coat).toBe(DEFAULT_SETTINGS.coat);
    expect(sanitizeSettings({ coat: 123 }).coat).toBe(DEFAULT_SETTINGS.coat);
    expect(sanitizeSettings({ coat: null }).coat).toBe(DEFAULT_SETTINGS.coat);
  });

  it('accepts all 7 valid accessories and falls back to none on invalid accessories', () => {
    const expectedAccessories = [
      'none',
      'tangerine',
      'frogHat',
      'ribbon',
      'bread',
      'crown',
      'sprout',
    ];
    expect(ACCESSORY_IDS).toEqual(expectedAccessories);
    expect(DEFAULT_SETTINGS.accessory).toBe('none');

    for (const accessory of ACCESSORY_IDS) {
      expect(sanitizeSettings({ accessory }).accessory).toBe(accessory);
    }

    expect(sanitizeSettings({ accessory: 'wizardHat' }).accessory).toBe('none');
    expect(sanitizeSettings({ accessory: '' }).accessory).toBe('none');
    expect(sanitizeSettings({ accessory: 42 }).accessory).toBe('none');
    expect(sanitizeSettings({ accessory: null }).accessory).toBe('none');
    expect(sanitizeSettings({ accessory: {} }).accessory).toBe('none');
  });

  it('preserves valid fields in partial patches and falls back for wrong types', () => {
    const partial = sanitizeSettings({
      coat: 'capybara',
      accessory: 'tangerine',
      scale: 1.25,
      paused: true,
      showHotspotDot: true,
      soundEnabled: 'yes',
      debugBones: 1,
    });

    expect(partial).toEqual({
      ...DEFAULT_SETTINGS,
      coat: 'capybara',
      accessory: 'tangerine',
      scale: 1.25,
      paused: true,
      showHotspotDot: true,
      soundEnabled: DEFAULT_SETTINGS.soundEnabled,
      debugBones: DEFAULT_SETTINGS.debugBones,
    });
  });
});

describe('parseHelperLine', () => {
  it('parses valid move events', () => {
    const event = parseHelperLine('{"type":"move","x":123.5,"y":-45.2}');
    expect(event).not.toBeNull();
    expect(event).toMatchObject({
      type: 'move',
      x: 123.5,
      y: -45.2,
    });
    if (event?.type === 'move') {
      expect(typeof event.timestamp).toBe('number');
    }
  });

  it('parses valid down events for left, right, and other buttons', () => {
    for (const button of ['left', 'right', 'other'] as const) {
      const event = parseHelperLine(JSON.stringify({ type: 'down', button, x: 10, y: 20 }));
      expect(event).toMatchObject({
        type: 'down',
        button,
        x: 10,
        y: 20,
      });
    }

    expect(parseHelperLine('{"type":"down","button":"middle","x":10,"y":20}')).toBeNull();
    expect(parseHelperLine('{"type":"down","button":"left","x":"10","y":20}')).toBeNull();
  });

  it('parses valid scroll events with and without coordinates', () => {
    const withCoords = parseHelperLine('{"type":"scroll","dx":1.5,"dy":-12.25,"x":400,"y":300}');
    expect(withCoords).toMatchObject({
      type: 'scroll',
      dx: 1.5,
      dy: -12.25,
      x: 400,
      y: 300,
    });

    const withoutCoords = parseHelperLine('{"type":"scroll","dx":0,"dy":8}');
    expect(withoutCoords).toMatchObject({
      type: 'scroll',
      dx: 0,
      dy: 8,
      x: undefined,
      y: undefined,
    });

    expect(parseHelperLine('{"type":"scroll","dx":0}')).toBeNull();
  });

  it('parses valid volumeKey events', () => {
    for (const direction of ['up', 'down', 'mute'] as const) {
      const event = parseHelperLine(JSON.stringify({ type: 'volumeKey', direction }));
      expect(event).toMatchObject({
        type: 'volumeKey',
        direction,
      });
    }

    expect(parseHelperLine('{"type":"volumeKey","direction":"max"}')).toBeNull();
  });

  it('parses valid status events and maps trusted flag to tracking mode', () => {
    expect(parseHelperLine('{"type":"status","trusted":true}')).toEqual({
      type: 'status',
      trusted: true,
      mode: 'cg-tap',
    });

    expect(parseHelperLine('{"type":"status","trusted":false}')).toEqual({
      type: 'status',
      trusted: false,
      mode: 'polling',
    });

    expect(parseHelperLine('{"type":"status","trusted":"true"}')).toBeNull();
  });

  it('parses valid fullscreen events and rejects invalid payloads', () => {
    const entered = parseHelperLine('{"type":"fullscreen","active":true}');
    expect(entered).toMatchObject({ type: 'fullscreen', active: true });

    const exited = parseHelperLine('{"type":"fullscreen","active":false}');
    expect(exited).toMatchObject({ type: 'fullscreen', active: false });

    expect(parseHelperLine('{"type":"fullscreen","active":"yes"}')).toBeNull();
    expect(parseHelperLine('{"type":"fullscreen"}')).toBeNull();
  });

  it('sanitizes hideInFullscreen with true as default', () => {
    expect(DEFAULT_SETTINGS.hideInFullscreen).toBe(true);
    expect(sanitizeSettings({}).hideInFullscreen).toBe(true);
    expect(sanitizeSettings({ hideInFullscreen: false }).hideInFullscreen).toBe(false);
    expect(sanitizeSettings({ hideInFullscreen: 'nope' }).hideInFullscreen).toBe(true);
  });

  it('returns null for empty, malformed, non-object, or unknown event lines', () => {
    expect(parseHelperLine('')).toBeNull();
    expect(parseHelperLine('   \n  ')).toBeNull();
    expect(parseHelperLine('{not valid json')).toBeNull();
    expect(parseHelperLine('null')).toBeNull();
    expect(parseHelperLine('123')).toBeNull();
    expect(parseHelperLine('"move"')).toBeNull();
    expect(parseHelperLine('[]')).toBeNull();
    expect(parseHelperLine('{}')).toBeNull();
    expect(parseHelperLine('{"type":"unknown","x":1,"y":2}')).toBeNull();
    expect(parseHelperLine('{"type":"move","x":10}')).toBeNull();
  });
});
