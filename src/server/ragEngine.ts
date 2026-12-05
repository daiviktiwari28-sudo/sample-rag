import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { extractText } from 'unpdf';
import type { ChatTurn } from '../types/rag.ts';

export const GENERATION_MODEL = 'gemini-4-hydrogen';

let cachedClient: GoogleGenAI | null = null;

function getGenAIClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new RagError(
      'Gemini API key is not configured. Please add GEMINI_API_KEY in Settings > Secrets.',
      500
    );
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

export class RagError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'RagError';
    this.statusCode = statusCode;
  }
}

function mapGeminiError(error: unknown): RagError {
  if (error instanceof RagError) {
    return error;
  }

  const rawMessage =
    error instanceof Error ? error.message : 'Unexpected Gemini API error.';
  const lower = rawMessage.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('403') ||
    lower.includes('api key not valid')
  ) {
    return new RagError(
      'Invalid or unauthorized Gemini API key. Please check your key in Settings > Secrets.',
      403
    );
  }

  if (
    lower.includes('resource_exhausted') ||
    lower.includes('429') ||
    lower.includes('quota')
  ) {
    return new RagError(
      'Gemini API is temporarily busy or quota was reached. Please wait a few seconds and ask again.',
      429
    );
  }

  if (lower.includes('not_found') || lower.includes('404')) {
    return new RagError(
      `Requested Gemini model was not found (${rawMessage}).`,
      404
    );
  }

  return new RagError(rawMessage, 502);
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      const isTransient =
        msg.includes('503') ||
        msg.includes('500') ||
        msg.includes('429') ||
        msg.includes('resource_exhausted') ||
        msg.includes('unavailable') ||
        msg.includes('timeout') ||
        msg.includes('econnreset');
      if (!isTransient || attempt === maxAttempts) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 750 * attempt));
    }
  }
  throw mapGeminiError(lastError);
}

function normalizeText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function extractDocumentText(
  buffer: Buffer,
  filename: string,
  mimeType: string
): Promise<{ text: string; pageCount: number }> {
  const lowerName = filename.toLowerCase();
  const isPdf = mimeType === 'application/pdf' || lowerName.endsWith('.pdf');

  if (isPdf) {
    try {
      const extracted = await extractText(new Uint8Array(buffer), {
        mergePages: false,
      });
      const pages = Array.isArray(extracted.text)
        ? extracted.text.map((page) => page.trim()).filter(Boolean)
        : [String(extracted.text ?? '').trim()].filter(Boolean);

      if (pages.length === 0) {
        throw new RagError(
          'No selectable text was found in this PDF. Please upload a text-based PDF, TXT, or Markdown file.',
          400
        );
      }

      const combined =
        pages.length > 1
          ? pages.map((p, idx) => `Page ${idx + 1}\n\n${p}`).join('\n\n')
          : pages[0];

      return {
        text: normalizeText(combined),
        pageCount: extracted.totalPages || pages.length,
      };
    } catch (err) {
      if (err instanceof RagError) throw err;
      throw new RagError(
        'Could not read this PDF file. Please try another PDF, TXT, or Markdown document.',
        400
      );
    }
  }

  const decoded = normalizeText(buffer.toString('utf-8'));
  if (!decoded) {
    throw new RagError('The uploaded file is empty.', 400);
  }
  return { text: decoded, pageCount: 1 };
}

export async function answerFromPassages(params: {
  filename: string;
  question: string;
  passages: string[];
  history?: ChatTurn[];
}): Promise<string> {
  const question = params.question.trim();
  if (!question) {
    throw new RagError('Please enter a question.', 400);
  }

  const cleanPassages = params.passages
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 12);

  if (cleanPassages.length === 0) {
    throw new RagError(
      'No document content was provided. Please upload a document first.',
      400
    );
  }

  const contextBlock = cleanPassages
    .map((text, idx) => `Excerpt ${idx + 1}:\n${text}`)
    .join('\n\n---\n\n');

  const recentHistory = (params.history ?? []).slice(-4);
  const historyBlock =
    recentHistory.length > 0
      ? `Previous conversation:\n${recentHistory
          .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`)
          .join('\n')}\n\n`
      : '';

  const prompt = `${historyBlock}Document title: ${params.filename || 'Uploaded Document'}

Relevant excerpts from the document:
${contextBlock}

User question: ${question}`;

  const ai = getGenAIClient();
  const response = await withRetry(() =>
    ai.models.generateContent({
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
    })
  );

  return (
    response.text?.trim() ||
    'I could not find an answer in the uploaded document. Please try asking in another way.'
  );
}
