import type { DocumentSummary, SourceExcerpt } from '../types/rag';

const CHUNK_SIZE = 1000;
const CHUNK_OVERLAP = 180;
const MAX_CHUNKS = 400;
const TOP_K_PASSAGES = 5;
const FULL_DOC_CHAR_THRESHOLD = 14000;
const MAX_FILE_BYTES = 15 * 1024 * 1024; // 15 MB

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

interface IndexedPassage extends SourceExcerpt {
  termFreqs: Map<string, number>;
  tokenCount: number;
}

export interface LocalIndexedDocument extends DocumentSummary {
  text: string;
  passages: IndexedPassage[];
  docFreqs: Map<string, number>;
  avgPassageLength: number;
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

function buildPassages(text: string): IndexedPassage[] {
  const passages: IndexedPassage[] = [];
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

      passages.push({
        id: `passage-${passages.length + 1}`,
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

export function createLocalDocument(params: {
  filename: string;
  mimeType: string;
  text: string;
  pageCount?: number;
}): LocalIndexedDocument {
  const cleanText = normalizeText(params.text);
  if (!cleanText) {
    throw new Error('The uploaded document appears to be empty.');
  }

  const passages = buildPassages(cleanText);
  if (passages.length === 0) {
    throw new Error('Could not read text from this document.');
  }

  const docFreqs = new Map<string, number>();
  let totalTokens = 0;
  for (const p of passages) {
    totalTokens += p.tokenCount;
    for (const term of p.termFreqs.keys()) {
      docFreqs.set(term, (docFreqs.get(term) ?? 0) + 1);
    }
  }

  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    id,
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
}

export async function parseFileInBrowser(
  file: File
): Promise<{ text: string; pageCount: number }> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('File is too large. Maximum supported size is 15 MB.');
  }

  const lowerName = file.name.toLowerCase();
  const isPdf = file.type === 'application/pdf' || lowerName.endsWith('.pdf');

  if (isPdf) {
    const buffer = await file.arrayBuffer();
    try {
      const { extractText } = await import('unpdf');
      const extracted = await extractText(new Uint8Array(buffer), {
        mergePages: false,
      });
      const pages = Array.isArray(extracted.text)
        ? extracted.text.map((p) => p.trim()).filter(Boolean)
        : [String(extracted.text ?? '').trim()].filter(Boolean);

      if (pages.length === 0) {
        throw new Error(
          'No selectable text was found in this PDF. Scanned image-only PDFs cannot be read.'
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
      if (
        err instanceof Error &&
        err.message.includes('No selectable text')
      ) {
        throw err;
      }
      throw new Error(
        'Could not read this PDF file. Please make sure it is a valid text-based PDF, or try uploading a TXT/Markdown file.'
      );
    }
  }

  const allowedExt = ['.txt', '.md', '.markdown', '.csv', '.json', '.log'];
  const isTextLike =
    file.type.startsWith('text/') ||
    file.type === 'application/json' ||
    allowedExt.some((ext) => lowerName.endsWith(ext));

  if (!isTextLike) {
    throw new Error(
      'Unsupported file type. Please upload a PDF, TXT, Markdown, CSV, or JSON file.'
    );
  }

  const rawText = await file.text();
  const clean = normalizeText(rawText);
  if (!clean) {
    throw new Error('The uploaded file is empty.');
  }

  return { text: clean, pageCount: 1 };
}

export function retrievePassagesForQuestion(
  doc: LocalIndexedDocument,
  question: string
): SourceExcerpt[] {
  const { passages, docFreqs, avgPassageLength } = doc;
  if (passages.length === 0) return [];

  const toExcerpt = (p: IndexedPassage): SourceExcerpt => ({
    id: p.id,
    text: p.text,
    startOffset: p.startOffset,
    endOffset: p.endOffset,
  });

  const isOverviewQuery =
    /\b(summar|overview|main point|key point|takeaway|gist|tldr|what is this (doc|file|about)|outline)\b/i.test(
      question
    );

  if (isOverviewQuery) {
    if (doc.text.length <= FULL_DOC_CHAR_THRESHOLD) {
      return passages.map(toExcerpt);
    }
    const count = Math.min(TOP_K_PASSAGES, passages.length);
    const picked: SourceExcerpt[] = [];
    for (let i = 0; i < count; i++) {
      const idx = Math.floor(
        (i * (passages.length - 1)) / Math.max(1, count - 1)
      );
      picked.push(toExcerpt(passages[idx]));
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
  const topScored = scored
    .filter((item) => item.score > 0)
    .slice(0, TOP_K_PASSAGES);

  if (topScored.length === 0) {
    if (doc.text.length <= FULL_DOC_CHAR_THRESHOLD) {
      return passages.map(toExcerpt);
    }
    return passages.slice(0, Math.min(TOP_K_PASSAGES, passages.length)).map(toExcerpt);
  }

  return topScored.map((item) => toExcerpt(item.passage));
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
