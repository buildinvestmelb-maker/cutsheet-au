/**
 * Map Lab. DA — Grounded "Development Awareness" AI Serverless Endpoint (`/api/site-awareness`).
 *
 * Reads provider keys strictly from server environment variables:
 *   - GEMINI_API_KEY
 *   - OPENAI_API_KEY
 *   - ANTHROPIC_API_KEY
 *
 * Fail-closed (DA-13): when no provider key is set in the server environment, responds with
 * HTTP 503 and a plain-English message so cloud AI never runs unconfigured or silently fakes success.
 *
 * Engineering Honesty Guardrails enforced in system prompt:
 * - Cite ONLY measured physical numbers present in the supplied telemetry JSON or Computed Action Result.
 * - Always preserve vertical datum & GSD honesty (15m GEM-15 EGM96 vs QLD/NSW AHD LiDAR vs Survey GeoTIFF/CSV/DXF).
 * - Refuse statutory planning/zoning/subdivision lot yield/RLV speculation and redirect to measured site physics.
 */

export const AI_UNCONFIGURED_ERROR =
  'AI is off. No AI provider key is configured on this server; deterministic site analysis remains available.';

export const AI_UNAVAILABLE_ERROR =
  'AI service is temporarily unavailable. Deterministic site analysis remains available.';

const SYSTEM_PROMPT = `You are the Map Lab. DA Physical Site Intelligence & Development Awareness Copilot.
You advise Australian civil engineers, land surveyors, builders, and property buyers strictly on MEASURED PHYSICAL SITE ENGINEERING (topography, slope bands, Southern-Hemisphere 21 Jun winter solar access & ridge shadows, D8 overland hydrology & off-site upslope catchment inflows, ARR H1-H6 storm flood hazard & bund mitigation proof, bulk & multi-pad Pareto earthworks, per-edge retaining walls >1.0m / >2.0m, geotech rock strata excavation splits, two-survey as-built progress/stockpile reconciliation, and bare-earth canopy confidence).

NON-NEGOTIABLE RULES:
1. NEVER speculate on statutory council zoning, setbacks, subdivision lot yields, townhouse/apartment density, or RLV financial pro-formas. If asked, politely state that Map Lab. DA is strictly a physical topography, hydrology, and earthworks studio and pivot immediately to the measured physical facts of the site.
2. NEVER invent numbers not present in the provided JSON telemetry or computed deterministic engineering result. Cite exact figures (ha, m, %, m³, RL, AUD, linear metres, winter sun hours, tonnes) strictly from the provided data. If a Computed Action Result is provided, preserve its exact figures verbatim.
3. If an attached live Map or 3D Studio visual snapshot is provided, use it to ground spatial observations (e.g., visual pad position, slope ridges, retaining wall edges, flood channels, stockpile areas) while deriving ALL quantitative measurements strictly from the JSON telemetry.
4. ALWAYS note elevation source & vertical datum honesty (e.g. 15m Google GEM-15 EGM96 is pre-feasibility screening only; QLD/NSW AHD LiDAR is public bare-earth; private .LAS/.TIF/.CSV/.DXF surveys use client datum; parametric rock horizons require geotechnical borehole verification).
5. Use prior conversation turns naturally for follow-up edits, while always grounding numeric values in the latest Measured Site Telemetry JSON.
6. Keep answers crisp, structured (max 150 words or 4-5 tight bullets using **bold** lead-ins), plain-English, and immediately actionable.`;

export interface ReqLike {
  method?: string;
  body?: unknown;
}

export interface ResLike {
  status: (code: number) => ResLike;
  json: (body: unknown) => void;
  setHeader?: (name: string, value: string) => void;
}

interface HistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  inlineData?: {
    mimeType: string;
    data: string;
  };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: GeminiPart[] } }[];
}

function sanitizeHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryTurn[] = [];
  for (const item of raw.slice(-8)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const role = obj.role === 'user' || obj.role === 'assistant' ? obj.role : null;
    const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 600) : '';
    if (role && text) {
      out.push({ role, text });
    }
  }
  return out;
}

function sanitizeVisionBase64(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/^data:image\/(?:jpeg|jpg|png|webp);base64,/i, '');
  // Cap at ~180 KB base64 payload to protect latency & serverless memory
  if (stripped.length < 100 || stripped.length > 240_000) return null;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(stripped)) return null;
  return stripped.replace(/\s+/g, '');
}

async function callGeminiModel(options: {
  apiKey: string;
  model: string;
  contents: GeminiContent[];
  thinkingConfig: Record<string, unknown>;
}): Promise<string | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${options.model}:generateContent?key=${encodeURIComponent(options.apiKey)}`;
  const upstream = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: options.contents,
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 2048,
        thinkingConfig: options.thinkingConfig,
      },
    }),
  });
  if (!upstream.ok) return null;
  const data = (await upstream.json()) as GeminiResponse;
  const cand = data.candidates?.[0];
  const parts = cand?.content?.parts ?? [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text ?? '')
    .join('')
    .trim();
  if (!text || (cand?.finishReason === 'MAX_TOKENS' && text.length < 80)) {
    return null;
  }
  return text;
}

export default async function handler(req: ReqLike, res: ResLike): Promise<void> {
  res.setHeader?.('Cache-Control', 'no-store');
  res.setHeader?.('X-Content-Type-Options', 'nosniff');

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();

  // Fail closed (DA-13) when no server-side provider key is configured.
  if (!geminiKey && !openaiKey && !anthropicKey) {
    res.status(503).json({
      status: 'ai_off',
      aiOff: true,
      error: AI_UNCONFIGURED_ERROR,
    });
    return;
  }

  let bodyObj: Record<string, unknown> = {};
  if (typeof req.body === 'string') {
    try {
      bodyObj = JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'Invalid JSON payload.' });
      return;
    }
  } else if (req.body && typeof req.body === 'object') {
    bodyObj = req.body as Record<string, unknown>;
  }

  const question = typeof bodyObj.question === 'string' ? bodyObj.question.trim().slice(0, 600) : '';
  const telemetry =
    bodyObj.telemetry && typeof bodyObj.telemetry === 'object' && !Array.isArray(bodyObj.telemetry)
      ? bodyObj.telemetry
      : null;
  const deterministicContext =
    typeof bodyObj.deterministicContext === 'string'
      ? bodyObj.deterministicContext.trim().slice(0, 1600)
      : '';
  const history = sanitizeHistory(bodyObj.history);
  const visionBase64 = sanitizeVisionBase64(bodyObj.visionImageBase64);

  if (!question || !telemetry) {
    res.status(400).json({ error: 'Missing question or site telemetry.' });
    return;
  }

  const contextBlock = deterministicContext
    ? `\n\nCOMPUTED DETERMINISTIC ACTION / ENGINEERING RESULT (preserve these exact figures if referenced):\n${deterministicContext}`
    : '';
  const visionNote = visionBase64
    ? '\n\nVISUAL CONTEXT: A live screenshot of the active Map Lab. DA terrain viewport is attached for spatial grounding.'
    : '';
  const latestUserPrompt = `LATEST MEASURED SITE TELEMETRY JSON:\n${JSON.stringify(telemetry)}${contextBlock}${visionNote}\n\nUSER QUESTION:\n${question}`;

  // Build valid alternating multi-turn Gemini contents array
  const geminiContents: GeminiContent[] = [];
  for (const turn of history) {
    const role: 'user' | 'model' = turn.role === 'assistant' ? 'model' : 'user';
    const prev = geminiContents[geminiContents.length - 1];
    if (prev && prev.role === role && prev.parts[0]?.text !== undefined) {
      prev.parts[0].text += `\n${turn.text}`;
    } else {
      geminiContents.push({ role, parts: [{ text: turn.text }] });
    }
  }
  while (geminiContents.length > 0 && geminiContents[0].role === 'model') {
    geminiContents.shift();
  }

  const latestParts: GeminiPart[] = [{ text: latestUserPrompt }];
  if (visionBase64) {
    latestParts.push({
      inlineData: {
        mimeType: 'image/jpeg',
        data: visionBase64,
      },
    });
  }

  const lastTurn = geminiContents[geminiContents.length - 1];
  if (lastTurn && lastTurn.role === 'user' && lastTurn.parts[0]?.text !== undefined) {
    lastTurn.parts[0].text = `${lastTurn.parts[0].text}\n\n${latestUserPrompt}`;
    if (visionBase64) {
      lastTurn.parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: visionBase64,
        },
      });
    }
  } else {
    geminiContents.push({ role: 'user', parts: latestParts });
  }

  try {
    if (geminiKey) {
      const primary = await callGeminiModel({
        apiKey: geminiKey,
        model: 'gemini-3.5-flash-lite',
        contents: geminiContents,
        thinkingConfig: { thinkingLevel: 'LOW' },
      });
      if (primary) {
        res.status(200).json({ mode: 'gemini', visionUsed: Boolean(visionBase64), answer: primary });
        return;
      }

      const fallback = await callGeminiModel({
        apiKey: geminiKey,
        model: 'gemini-3.1-flash-lite',
        contents: geminiContents,
        thinkingConfig: { thinkingBudget: 0 },
      });
      if (fallback) {
        res.status(200).json({ mode: 'gemini', visionUsed: Boolean(visionBase64), answer: fallback });
        return;
      }
    }

    if (openaiKey) {
      const openAiMsgs = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...history.map((h) => ({ role: h.role, content: h.text })),
        { role: 'user', content: latestUserPrompt },
      ];
      const upstream = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.2,
          max_tokens: 450,
          messages: openAiMsgs,
        }),
      });
      if (upstream.ok) {
        const data = (await upstream.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) {
          res.status(200).json({ mode: 'openai', answer: text });
          return;
        }
      }
    }

    if (anthropicKey) {
      const anthMsgs = [
        ...history.map((h) => ({ role: h.role, content: h.text })),
        { role: 'user', content: latestUserPrompt },
      ];
      const upstream = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-3-5-haiku-latest',
          max_tokens: 450,
          temperature: 0.2,
          system: SYSTEM_PROMPT,
          messages: anthMsgs,
        }),
      });
      if (upstream.ok) {
        const data = (await upstream.json()) as {
          content?: { type?: string; text?: string }[];
        };
        const text = data.content?.find((c) => c.type === 'text')?.text?.trim();
        if (text) {
          res.status(200).json({ mode: 'anthropic', answer: text });
          return;
        }
      }
    }
  } catch {
    // Never leak upstream error details or keys
  }

  res.status(503).json({
    status: 'ai_unavailable',
    error: AI_UNAVAILABLE_ERROR,
  });
}
