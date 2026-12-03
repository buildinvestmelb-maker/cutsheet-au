import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import vercelConfig from '../../vercel.json';
import {
  ALLOWED_DESKTOP_ORIGINS,
  BRIDGE_RATE_LIMIT_MAX,
  MAX_BRIDGE_MESSAGE_BYTES,
  __resetOriginGuardForTests,
  __setBridgeEnvOverrideForTests,
  buildFrameAncestorsCsp,
  createWindowRateLimiter,
  getAllowedHostOrigins,
  isAllowedHostOrigin,
  normalizeExactOrigin,
  parseExtraOrigins,
  resolveInitialHostOrigin,
  validateInboundHostMessage,
} from './originGuard';

const DESKTOP_ORIGIN_WWW = 'https://www.developmentawareness.com';
const DESKTOP_ORIGIN_APEX = 'https://developmentawareness.com';

function setReferrer(url: string): void {
  Object.defineProperty(document, 'referrer', {
    configurable: true,
    value: url,
  });
}

describe('CutSheet.lab DA-11 originGuard & frame-ancestors CSP', () => {
  const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
  const originalReferrerDescriptor = Object.getOwnPropertyDescriptor(document, 'referrer');
  const originalAncestorDescriptor = Object.getOwnPropertyDescriptor(
    window.location,
    'ancestorOrigins',
  );

  beforeEach(() => {
    __resetOriginGuardForTests();
    setReferrer('');
  });

  afterEach(() => {
    __resetOriginGuardForTests();
    if (originalParentDescriptor) {
      Object.defineProperty(window, 'parent', originalParentDescriptor);
    }
    if (originalReferrerDescriptor) {
      Object.defineProperty(document, 'referrer', originalReferrerDescriptor);
    } else {
      setReferrer('');
    }
    if (originalAncestorDescriptor) {
      Object.defineProperty(window.location, 'ancestorOrigins', originalAncestorDescriptor);
    } else {
      Reflect.deleteProperty(window.location as unknown as Record<string, unknown>, 'ancestorOrigins');
    }
  });

  it('allows strictly the exact www and apex desktop origins and rejects all other origins', () => {
    expect(ALLOWED_DESKTOP_ORIGINS).toEqual([DESKTOP_ORIGIN_WWW, DESKTOP_ORIGIN_APEX]);
    expect(Array.from(getAllowedHostOrigins())).toEqual([DESKTOP_ORIGIN_WWW, DESKTOP_ORIGIN_APEX]);

    expect(isAllowedHostOrigin(DESKTOP_ORIGIN_WWW)).toBe(true);
    expect(isAllowedHostOrigin(DESKTOP_ORIGIN_APEX)).toBe(true);

    // Must reject CutSheet's own address, preview vercel.app domains, look-alikes, http, wildcards, and null
    expect(isAllowedHostOrigin('https://cutsheet-au-3f2y.vercel.app')).toBe(false);
    expect(isAllowedHostOrigin('https://development-awareness-website.vercel.app')).toBe(false);
    expect(isAllowedHostOrigin('https://evil-developmentawareness.com')).toBe(false);
    expect(isAllowedHostOrigin('https://www.developmentawareness.com.evil.example')).toBe(false);
    expect(isAllowedHostOrigin('http://www.developmentawareness.com')).toBe(false);
    expect(isAllowedHostOrigin('http://127.0.0.1:3000')).toBe(false);
    expect(isAllowedHostOrigin('*')).toBe(false);
    expect(isAllowedHostOrigin('null')).toBe(false);
    expect(isAllowedHostOrigin('')).toBe(false);
    expect(isAllowedHostOrigin(null)).toBe(false);
    expect(isAllowedHostOrigin(undefined)).toBe(false);
  });

  it('normalizes exact origins and rejects wildcards, paths, credentials, and non-http schemes', () => {
    expect(normalizeExactOrigin(' https://www.developmentawareness.com/ ')).toBe(DESKTOP_ORIGIN_WWW);
    expect(normalizeExactOrigin('http://127.0.0.1:4100')).toBe('http://127.0.0.1:4100');
    expect(normalizeExactOrigin('https://*.developmentawareness.com')).toBeNull();
    expect(normalizeExactOrigin('*')).toBeNull();
    expect(normalizeExactOrigin('https://www.developmentawareness.com/computer')).toBeNull();
    expect(normalizeExactOrigin('https://user:pass@www.developmentawareness.com')).toBeNull();
    expect(normalizeExactOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeExactOrigin('not-a-url')).toBeNull();
  });

  it('supports VITE_BRIDGE_EXTRA_ORIGINS in non-production, ignores it in Vercel production, and keeps vercel.json CSP aligned', () => {
    __setBridgeEnvOverrideForTests({
      extraOriginsRaw:
        'http://127.0.0.1:4100, https://*.vercel.app, *, http://127.0.0.1:4100, https://bad.example/path',
      vercelEnv: 'preview',
    });

    expect(parseExtraOrigins()).toEqual(['http://127.0.0.1:4100']);
    expect(isAllowedHostOrigin('http://127.0.0.1:4100')).toBe(true);
    expect(isAllowedHostOrigin('https://anything.vercel.app')).toBe(false);
    expect(buildFrameAncestorsCsp()).toBe(
      `frame-ancestors 'self' ${DESKTOP_ORIGIN_WWW} ${DESKTOP_ORIGIN_APEX} http://127.0.0.1:4100`,
    );

    // Production defence in depth: VERCEL_ENV=production unconditionally drops extra origins
    __setBridgeEnvOverrideForTests({
      extraOriginsRaw: 'http://127.0.0.1:4100',
      vercelEnv: 'production',
    });

    expect(parseExtraOrigins()).toEqual([]);
    expect(isAllowedHostOrigin('http://127.0.0.1:4100')).toBe(false);
    const prodCsp = buildFrameAncestorsCsp();
    expect(prodCsp).toBe(`frame-ancestors 'self' ${DESKTOP_ORIGIN_WWW} ${DESKTOP_ORIGIN_APEX}`);

    const cspHeader = vercelConfig.headers
      .flatMap((entry) => entry.headers)
      .find((header) => header.key === 'Content-Security-Policy');
    const directives = (cspHeader?.value ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean);
    const frameAncestors = directives.find((d) => d.startsWith('frame-ancestors'));
    expect(frameAncestors).toBe(prodCsp);
    expect(frameAncestors).not.toContain('*');
  });

  it('resolves initial host origin from ancestorOrigins before referrer and returns null for untrusted parents', () => {
    setReferrer(`${DESKTOP_ORIGIN_WWW}/computer`);
    expect(resolveInitialHostOrigin()).toBe(DESKTOP_ORIGIN_WWW);

    Object.defineProperty(window.location, 'ancestorOrigins', {
      configurable: true,
      value: [DESKTOP_ORIGIN_APEX],
    });
    expect(resolveInitialHostOrigin()).toBe(DESKTOP_ORIGIN_APEX);

    Object.defineProperty(window.location, 'ancestorOrigins', {
      configurable: true,
      value: ['https://evil.example'],
    });
    setReferrer('https://evil.example/frame');
    expect(resolveInitialHostOrigin()).toBeNull();
  });

  it('validates event.source === window.parent, exact origin, 64 KiB cap, and 30 msg/s rate limit', () => {
    const mockParent = { postMessage: () => {} } as unknown as Window;
    const otherWindow = { postMessage: () => {} } as unknown as Window;
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: mockParent,
    });

    let nowMs = 10_000;
    const rateLimiter = createWindowRateLimiter({ now: () => nowMs });

    // Self-posted noise is ignored silently
    const selfVerdict = validateInboundHostMessage({
      event: { origin: DESKTOP_ORIGIN_WWW, source: window, data: { type: 'OS_INIT' } },
      rateLimiter,
    });
    expect(selfVerdict.ok).toBe(false);
    if (!selfVerdict.ok) {
      expect(selfVerdict.silent).toBe(true);
      expect(selfVerdict.reason).toBe('self_source');
    }

    // Wrong source window (even with valid desktop origin) is rejected
    const wrongSource = validateInboundHostMessage({
      event: { origin: DESKTOP_ORIGIN_WWW, source: otherWindow, data: { type: 'OS_INIT' } },
      rateLimiter,
    });
    expect(wrongSource.ok).toBe(false);
    if (!wrongSource.ok) {
      expect(wrongSource.reason).toBe('untrusted_source');
    }

    // Untrusted origin (including own address) is rejected
    const wrongOrigin = validateInboundHostMessage({
      event: {
        origin: 'https://cutsheet-au-3f2y.vercel.app',
        source: mockParent,
        data: { type: 'OS_INIT' },
      },
      rateLimiter,
    });
    expect(wrongOrigin.ok).toBe(false);
    if (!wrongOrigin.ok) {
      expect(wrongOrigin.reason).toBe('untrusted_origin');
    }

    // Payload exceeding 64 KiB is rejected
    const oversized = validateInboundHostMessage({
      event: {
        origin: DESKTOP_ORIGIN_WWW,
        source: mockParent,
        data: { type: 'OS_PROJECT_SYNC', blob: 'x'.repeat(MAX_BRIDGE_MESSAGE_BYTES + 100) },
      },
      rateLimiter,
    });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.reason).toBe('payload_too_large');
    }

    // Rate limit allows 30 messages per 1000 ms window and drops the 31st
    const rl2 = createWindowRateLimiter({ now: () => nowMs });
    for (let i = 0; i < BRIDGE_RATE_LIMIT_MAX; i += 1) {
      const ok = validateInboundHostMessage({
        event: {
          origin: DESKTOP_ORIGIN_WWW,
          source: mockParent,
          data: { type: 'OS_RENDER_STATE', active: i % 2 === 0 },
        },
        rateLimiter: rl2,
      });
      expect(ok.ok).toBe(true);
    }
    const flooded = validateInboundHostMessage({
      event: {
        origin: DESKTOP_ORIGIN_WWW,
        source: mockParent,
        data: { type: 'OS_RENDER_STATE', active: true },
      },
      rateLimiter: rl2,
    });
    expect(flooded.ok).toBe(false);
    if (!flooded.ok) {
      expect(flooded.reason).toBe('rate_limit_exceeded');
    }

    // Next 1000 ms window opens cleanly
    nowMs += 1_000;
    const recovered = validateInboundHostMessage({
      event: {
        origin: DESKTOP_ORIGIN_WWW,
        source: mockParent,
        data: { type: 'OS_RENDER_STATE', active: true },
      },
      rateLimiter: rl2,
    });
    expect(recovered.ok).toBe(true);
  });
});
