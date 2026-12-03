import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler, {
  AI_UNAVAILABLE_ERROR,
  AI_UNCONFIGURED_ERROR,
  type ResLike,
} from './site-awareness.ts';

function createMockRes() {
  let statusCode = 200;
  let body: unknown = null;
  const headers: Record<string, string> = {};
  const res: ResLike = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
    },
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
  };
  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers,
  };
}

describe('api/site-awareness (DA-13 fail-closed AI endpoint)', () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;

  beforeEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
  });

  afterEach(() => {
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
    else delete process.env.GEMINI_API_KEY;

    if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
    else delete process.env.OPENAI_API_KEY;

    if (prevAnthropic !== undefined) process.env.ANTHROPIC_API_KEY = prevAnthropic;
    else delete process.env.ANTHROPIC_API_KEY;

    vi.restoreAllMocks();
  });

  it('rejects non-POST methods with 405', async () => {
    const mock = createMockRes();
    await handler({ method: 'GET' }, mock.res);
    expect(mock.getStatus()).toBe(405);
    expect(mock.getBody()).toEqual({ error: 'Method not allowed.' });
    expect(mock.getHeaders()['Cache-Control']).toBe('no-store');
    expect(mock.getHeaders()['X-Content-Type-Options']).toBe('nosniff');
  });

  it('fails closed with 503 and a plain-English message when no AI env key is configured', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const mock = createMockRes();

    await handler(
      {
        method: 'POST',
        body: {
          question: 'Summarise site slopes',
          telemetry: { siteName: 'South Brisbane', areaHa: 0.14 },
        },
      },
      mock.res,
    );

    expect(mock.getStatus()).toBe(503);
    expect(mock.getBody()).toEqual({
      status: 'ai_off',
      aiOff: true,
      error: AI_UNCONFIGURED_ERROR,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('treats whitespace-only env keys as unconfigured and fails closed with 503', async () => {
    process.env.GEMINI_API_KEY = '   ';
    process.env.OPENAI_API_KEY = '\t';
    process.env.ANTHROPIC_API_KEY = '\n';

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const mock = createMockRes();

    await handler(
      {
        method: 'POST',
        body: {
          question: 'Audit drainage',
          telemetry: { siteName: 'Test Site' },
        },
      },
      mock.res,
    );

    expect(mock.getStatus()).toBe(503);
    expect(mock.getBody()).toEqual({
      status: 'ai_off',
      aiOff: true,
      error: AI_UNCONFIGURED_ERROR,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('validates payload and fails closed with 503 if upstream AI provider fails without leaking keys', async () => {
    process.env.OPENAI_API_KEY = 'sk-test-secret-do-not-leak';

    const missingMock = createMockRes();
    await handler({ method: 'POST', body: { question: '' } }, missingMock.res);
    expect(missingMock.getStatus()).toBe(400);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Upstream failure with sk-test-secret-do-not-leak'));
    const failMock = createMockRes();

    await handler(
      {
        method: 'POST',
        body: {
          question: 'Audit drainage',
          telemetry: { siteName: 'Test Site' },
        },
      },
      failMock.res,
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(failMock.getStatus()).toBe(503);
    expect(failMock.getBody()).toEqual({
      status: 'ai_unavailable',
      error: AI_UNAVAILABLE_ERROR,
    });
    expect(JSON.stringify(failMock.getBody())).not.toContain('sk-test-secret-do-not-leak');
  });

  it('reads provider keys from env and returns grounded answer when upstream succeeds', async () => {
    process.env.ANTHROPIC_API_KEY = 'ant-test-key';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'Measured average slope is 4.2% across 0.14 ha.' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const mock = createMockRes();

    await handler(
      {
        method: 'POST',
        body: {
          question: 'What is the average slope?',
          telemetry: { siteName: 'South Brisbane', avgSlopePct: 4.2, areaHa: 0.14 },
        },
      },
      mock.res,
    );

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'x-api-key': 'ant-test-key' }),
      }),
    );
    expect(mock.getStatus()).toBe(200);
    expect(mock.getBody()).toEqual({
      mode: 'anthropic',
      answer: 'Measured average slope is 4.2% across 0.14 ha.',
    });
  });
});
