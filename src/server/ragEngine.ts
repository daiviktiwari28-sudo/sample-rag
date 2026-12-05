import crypto from 'node:crypto';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { extractText } from 'unpdf';
import type {
  ChatTurn,
  DocumentSummary,
  IndexedDocumentView,
  QueryResponse,
  SourceExcerpt,
} from '../types/rag.ts';

export const GENERATION_MODEL = 'gemini-4-hydrogen';

const CHUNK_SIZE = 1000;
const CHUNK_OVERLAP = 180;
const MAX_CHUNKS = 400;
const TOP_K_PASSAGES = 5;
const FULL_DOC_CHAR_THRESHOLD = 14000;

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'done', 'for', 'from', 'had',
  'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'me', 'more', 'most',
  'my', 'no', 'nor', 'not', 'now', 'of', 'on', 'once', 'only', 'or', 'other',
  'our', 'out', 'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they',
  'this', 'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who',
  'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'about', 'explain',
  'tell', 'give', 'list', 'describe', 'document', 'file', 'text', 'paper',
]);

interface StoredPassage extends SourceExcerpt {
  index: number;
  termFreqs: Map<string, number>;
  tokenCount: number;
}

interface StoredDocument extends DocumentSummary {
  text: string;
  passages: StoredPassage[];
  docFreqs: Map<string, number>;
  avgPassageLength: number;
}

const documentStore = new Map<string, StoredDocument>();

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

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function normalizeToken(raw: string): string {
  let word = raw.toLowerCase();
  if (word.length > 5 && word.endsWith('ing')) {
    word = word.slice(0, -3);
  } else if (word.length > 4 && word.endsWith('ed')) {
    word = word.slice(0, -2);
  } else if (word.length > 4 && word.endsWith('es')) {
    word = word.slice(0, -2);
  } else if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) {
    word = word.slice(0, -1);
  }
  return word;
}

function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const tokens: string[] = [];
  for (const m of matches) {
    if (m.length <= 1 || STOP_WORDS.has(m)) continue;
    tokens.push(normalizeToken(m));
  }
  return tokens;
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

  const allowedExt = ['.txt', '.md', '.markdown', '.csv', '.json', '.log'];
  const isTextLike =
    mimeType.startsWith('text/') ||
    mimeType === 'application/json' ||
    allowedExt.some((ext) => lowerName.endsWith(ext));

  if (!isTextLike) {
    throw new RagError(
      'Unsupported file type. Please upload a PDF, TXT, Markdown, CSV, or JSON file.',
      400
    );
  }

  const decoded = normalizeText(buffer.toString('utf-8'));
  if (!decoded) {
    throw new RagError('The uploaded file is empty.', 400);
  }

  return { text: decoded, pageCount: 1 };
}

function buildPassages(text: string): StoredPassage[] {
  const passages: StoredPassage[] = [];
  const totalLen = text.length;
  let cursor = 0;

  while (cursor < totalLen && passages.length < MAX_CHUNKS) {
    let end = Math.min(cursor + CHUNK_SIZE, totalLen);

    if (end < totalLen) {
      const windowStart = cursor + Math.floor(CHUNK_SIZE * 0.55);
      const slice = text.slice(windowStart, end);

      const paragraphBreak = slice.lastIndexOf('\n\n');
      const sentenceBreak = Math.max(
        slice.lastIndexOf('. '),
        slice.lastIndexOf('? '),
        slice.lastIndexOf('! '),
        slice.lastIndexOf('.\n')
      );
      const lineBreak = slice.lastIndexOf('\n');
      const wordBreak = slice.lastIndexOf(' ');

      if (paragraphBreak !== -1) {
        end = windowStart + paragraphBreak + 2;
      } else if (sentenceBreak !== -1) {
        end = windowStart + sentenceBreak + 2;
      } else if (lineBreak !== -1) {
        end = windowStart + lineBreak + 1;
      } else if (wordBreak !== -1) {
        end = windowStart + wordBreak + 1;
      }
    }

    const rawSlice = text.slice(cursor, end);
    const leadingTrim = rawSlice.length - rawSlice.trimStart().length;
    const trailingTrim = rawSlice.length - rawSlice.trimEnd().length;
    const startOffset = cursor + leadingTrim;
    const endOffset = Math.max(startOffset, end - trailingTrim);
    const content = text.slice(startOffset, endOffset);

    if (content.length > 0) {
      const tokens = tokenize(content);
      const termFreqs = new Map<string, number>();
      for (const token of tokens) {
        termFreqs.set(token, (termFreqs.get(token) ?? 0) + 1);
      }

      const index = passages.length + 1;
      passages.push({
        id: `passage-${index}`,
        index,
        text: content,
        startOffset,
        endOffset,
        termFreqs,
        tokenCount: tokens.length,
      });
    }

    if (end >= totalLen) break;

    const nextCursor = Math.max(cursor + 1, end - CHUNK_OVERLAP);
    if (
      nextCursor > 0 &&
      nextCursor < totalLen &&
      !/\s/.test(text[nextCursor - 1])
    ) {
      const nextSpace = text.indexOf(' ', nextCursor);
      cursor = nextSpace !== -1 && nextSpace < end ? nextSpace + 1 : nextCursor;
    } else {
      cursor = nextCursor;
    }
  }

  return passages;
}

function retrieveRelevantPassages(
  doc: StoredDocument,
  question: string
): StoredPassage[] {
  const { passages, docFreqs, avgPassageLength } = doc;
  if (passages.length === 0) return [];

  const isOverviewQuery =
    /\b(summar|overview|main point|key point|takeaway|gist|tldr|what is this (doc|file|about)|outline)\b/i.test(
      question
    );

  // For overview queries on short documents, return evenly distributed passages
  if (isOverviewQuery) {
    if (doc.text.length <= FULL_DOC_CHAR_THRESHOLD) {
      return passages;
    }
    const count = Math.min(TOP_K_PASSAGES, passages.length);
    const picked: StoredPassage[] = [];
    for (let i = 0; i < count; i++) {
      const idx = Math.floor((i * (passages.length - 1)) / Math.max(1, count - 1));
      picked.push(passages[idx]);
    }
    return picked;
  }

  const queryTokens = tokenize(question);
  const lowerQuestion = question.toLowerCase();
  const N = passages.length;
  const k1 = 1.5;
  const b = 0.75;
  const avgLen = Math.max(1, avgPassageLength);

  const scored = passages.map((passage) => {
    let score = 0;
    const seen = new Set<string>();

    for (const token of queryTokens) {
      if (seen.has(token)) continue;
      seen.add(token);

      const tf = passage.termFreqs.get(token) ?? 0;
      if (tf === 0) continue;

      const df = docFreqs.get(token) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const numerator = tf * (k1 + 1);
      const denominator = tf + k1 * (1 - b + b * (passage.tokenCount / avgLen));
      score += idf * (numerator / denominator);
    }

    // Slight boost for exact multi-word phrase matches
    if (queryTokens.length >= 2) {
      const lowerPassage = passage.text.toLowerCase();
      const rawWords = lowerQuestion.match(/[a-z0-9]{3,}/g) ?? [];
      for (let i = 0; i < rawWords.length - 1; i++) {
        const bigram = `${rawWords[i]} ${rawWords[i + 1]}`;
        if (lowerPassage.includes(bigram)) {
          score += 1.25;
        }
      }
    }

    return { passage, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const topScored = scored.filter((item) => item.score > 0).slice(0, TOP_K_PASSAGES);

  // If no strong lexical hits (e.g. heavily paraphrased question), provide representative context
  if (topScored.length === 0) {
    if (doc.text.length <= FULL_DOC_CHAR_THRESHOLD) {
      return passages;
    }
    return passages.slice(0, Math.min(TOP_K_PASSAGES, passages.length));
  }

  return topScored.map((item) => item.passage);
}

function toSummary(doc: StoredDocument): DocumentSummary {
  return {
    id: doc.id,
    filename: doc.filename,
    mimeType: doc.mimeType,
    wordCount: doc.wordCount,
    pageCount: doc.pageCount,
    createdAt: doc.createdAt,
  };
}

function toView(doc: StoredDocument): IndexedDocumentView {
  return {
    ...toSummary(doc),
    text: doc.text,
  };
}

export function indexDocument(params: {
  filename: string;
  mimeType: string;
  text: string;
  pageCount?: number;
}): IndexedDocumentView {
  const cleanText = normalizeText(params.text);
  if (!cleanText) {
    throw new RagError('Document text is empty.', 400);
  }

  const passages = buildPassages(cleanText);
  if (passages.length === 0) {
    throw new RagError('Could not read content from the uploaded document.', 400);
  }

  // Build BM25 document frequency index locally (instant, zero API quota used on upload)
  const docFreqs = new Map<string, number>();
  let totalTokens = 0;
  for (const p of passages) {
    totalTokens += p.tokenCount;
    for (const term of p.termFreqs.keys()) {
      docFreqs.set(term, (docFreqs.get(term) ?? 0) + 1);
    }
  }

  const doc: StoredDocument = {
    id: crypto.randomUUID(),
    filename: params.filename.trim() || 'Untitled Document.txt',
    mimeType: params.mimeType || 'text/plain',
    text: cleanText,
    wordCount: countWords(cleanText),
    pageCount: params.pageCount ?? 1,
    createdAt: new Date().toISOString(),
    passages,
    docFreqs,
    avgPassageLength: totalTokens / passages.length,
  };

  documentStore.set(doc.id, doc);
  return toView(doc);
}

export function listDocuments(): DocumentSummary[] {
  return Array.from(documentStore.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(toSummary);
}

export function getDocumentView(docId: string): IndexedDocumentView | null {
  const doc = documentStore.get(docId);
  return doc ? toView(doc) : null;
}

export function deleteDocument(docId: string): boolean {
  return documentStore.delete(docId);
}

export async function queryDocument(params: {
  docId: string;
  question: string;
  history?: ChatTurn[];
}): Promise<QueryResponse> {
  const doc = documentStore.get(params.docId);
  if (!doc) {
    throw new RagError('Document not found. Please upload a document first.', 404);
  }

  const question = params.question.trim();
  if (!question) {
    throw new RagError('Please enter a question.', 400);
  }

  const retrieved = retrieveRelevantPassages(doc, question);

  const contextBlock = retrieved
    .map((passage, idx) => `Excerpt ${idx + 1}:\n${passage.text}`)
    .join('\n\n---\n\n');

  const recentHistory = (params.history ?? []).slice(-4);
  const historyBlock =
    recentHistory.length > 0
      ? `Previous conversation:\n${recentHistory
          .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`)
          .join('\n')}\n\n`
      : '';

  const prompt = `${historyBlock}Document title: ${doc.filename}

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

  const answer =
    response.text?.trim() ||
    'I could not find an answer in the uploaded document. Please try asking in another way.';

  const sources: SourceExcerpt[] = retrieved.slice(0, 3).map((p) => ({
    id: p.id,
    text: p.text,
    startOffset: p.startOffset,
    endOffset: p.endOffset,
  }));

  return { answer, sources };
}

export const SAMPLE_LECTURE_FILENAME = 'CS402_RAG_Notes.md';
export const SAMPLE_LECTURE_CONTENT = `# CS402 Lecture Notes: Retrieval-Augmented Generation (RAG)

## 1. Why Retrieval-Augmented Generation?
Large Language Models learn general knowledge during training, but they cannot read private notes, newly published papers, or custom project files on their own. When asked about topics outside their training data, they may guess or hallucinate.

Retrieval-Augmented Generation (RAG) solves this by connecting a language model to an external document search step. Instead of relying on memory alone, the system first searches the uploaded document for the most relevant passages and then generates an answer grounded directly in those passages.

## 2. How Document Search Works
When a user uploads a PDF or text file, the system extracts its clean text and builds a searchable index of overlapping passages. When a question is asked, a retrieval algorithm such as BM25 or vector similarity ranks the passages and selects the ones most relevant to the question.

Using overlapping passages ensures that important sentences near section boundaries are never split awkwardly or lost during retrieval.

## 3. Grounded Answer Generation
Once the most relevant passages are retrieved, they are sent along with the user's question to a language model such as Gemini. A strict prompt instructs the model to answer using only the provided text and to clearly say so if the document does not cover the question.

## 4. Key Benefits for College Projects
1. Accurate Answers: Responses stay faithful to the uploaded lecture notes, lab manual, or research paper.
2. No Model Retraining: Updating knowledge is as simple as uploading a new document.
3. Transparency: Users can read the original document side-by-side and verify where the answer came from.`;
