import { GoogleGenAI, ThinkingLevel } from '@google/genai';

interface VercelRequestLike {
  method?: string;
  body?: unknown;
}

interface VercelResponseLike {
  status: (code: number) => VercelResponseLike;
  json: (body: unknown) => void;
  setHeader: (name: string, value: string) => void;
  end: (body?: string) => void;
}

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

const GENERATION_MODEL = 'gemini-4-hydrogen';

function parseBody(rawBody: unknown): Record<string, unknown> {
  if (!rawBody) return {};
  if (typeof rawBody === 'string') {
    try {
      const parsed = JSON.parse(rawBody);
      return typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (typeof rawBody === 'object') {
    return rawBody as Record<string, unknown>;
  }
  return {};
}

function formatGeminiError(error: unknown): { status: number; message: string } {
  const rawMessage =
    error instanceof Error ? error.message : 'Unexpected Gemini API error.';
  const lower = rawMessage.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('403') ||
    lower.includes('api key not valid')
  ) {
    return {
      status: 403,
      message:
        'Invalid or unauthorized Gemini API key. Check GEMINI_API_KEY in your environment variables.',
    };
  }

  if (
    lower.includes('resource_exhausted') ||
    lower.includes('429') ||
    lower.includes('quota')
  ) {
    return {
      status: 429,
      message:
        'Gemini API is temporarily busy or quota was reached. Please wait a few seconds and try again.',
    };
  }

  return { status: 502, message: rawMessage };
}

export default async function handler(
  req: VercelRequestLike,
  res: VercelResponseLike
) {
  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    res.status(500).json({
      error:
        'GEMINI_API_KEY is not set. Add GEMINI_API_KEY in your Vercel Project Settings > Environment Variables and redeploy.',
    });
    return;
  }

  const body = parseBody(req.body);
  const filename =
    typeof body.filename === 'string' && body.filename.trim()
      ? body.filename.trim()
      : 'Uploaded Document';
  const question =
    typeof body.question === 'string' ? body.question.trim() : '';
  const passages = Array.isArray(body.passages)
    ? body.passages
        .filter((p): p is string => typeof p === 'string')
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 12)
    : [];
  const history = Array.isArray(body.history)
    ? (body.history as ChatTurn[])
        .filter(
          (t) =>
            t &&
            (t.role === 'user' || t.role === 'assistant') &&
            typeof t.content === 'string'
        )
        .slice(-4)
    : [];

  if (!question) {
    res.status(400).json({ error: 'Please enter a question.' });
    return;
  }

  if (passages.length === 0) {
    res
      .status(400)
      .json({ error: 'Please upload a document before asking a question.' });
    return;
  }

  const contextBlock = passages
    .map((text, idx) => `Excerpt ${idx + 1}:\n${text}`)
    .join('\n\n---\n\n');

  const historyBlock =
    history.length > 0
      ? `Previous conversation:\n${history
          .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`)
          .join('\n')}\n\n`
      : '';

  const prompt = `${historyBlock}Document title: ${filename}

Relevant excerpts from the document:
${contextBlock}

User question: ${question}`;

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const response = await ai.models.generateContent({
      model: GENERATION_MODEL,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        systemInstruction:
          'You are a helpful document Q&A assistant. ' +
          'Answer the user question strictly using ONLY the provided excerpts from the uploaded document. ' +
          'Write in clear, natural, easy-to-read English (do not mention excerpt numbers or chunk IDs in the answer). ' +
          'If the uploaded document does not contain the answer, simply and clearly state that the document does not mention it. ' +
          'Keep answers concise and well-organized.',
      },
    });

    const answer =
      response.text?.trim() ||
      'I could not find an answer in the uploaded document. Please try asking in another way.';

    res.status(200).json({ answer });
  } catch (err) {
    const mapped = formatGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
}
