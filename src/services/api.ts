import type { ChatTurn } from '../types/rag';

async function parseJsonResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof payload?.error === 'string' && payload.error
        ? payload.error
        : `Request failed with status ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export async function parseFileOnServerFallback(
  file: File
): Promise<{ text: string; pageCount: number }> {
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch('/api/documents/upload', {
    method: 'POST',
    body: formData,
  });
  const data = await parseJsonResponse<{ text: string; pageCount: number }>(res);
  return { text: data.text, pageCount: data.pageCount };
}

export async function queryGeminiWithPassages(params: {
  filename: string;
  question: string;
  passages: string[];
  history: ChatTurn[];
}): Promise<string> {
  const res = await fetch('/api/rag/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await parseJsonResponse<{ answer: string }>(res);
  return data.answer;
}
