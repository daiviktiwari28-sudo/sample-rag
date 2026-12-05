import type {
  ChatTurn,
  DocumentSummary,
  IndexedDocumentView,
  QueryResponse,
} from '../types/rag';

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

export async function fetchDocuments(): Promise<DocumentSummary[]> {
  const res = await fetch('/api/documents');
  const data = await parseJsonResponse<{ documents: DocumentSummary[] }>(res);
  return data.documents;
}

export async function fetchDocumentById(id: string): Promise<IndexedDocumentView> {
  const res = await fetch(`/api/documents/${encodeURIComponent(id)}`);
  const data = await parseJsonResponse<{ document: IndexedDocumentView }>(res);
  return data.document;
}

export async function uploadDocumentFile(file: File): Promise<IndexedDocumentView> {
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch('/api/documents/upload', {
    method: 'POST',
    body: formData,
  });
  const data = await parseJsonResponse<{ document: IndexedDocumentView }>(res);
  return data.document;
}

export async function indexPastedText(
  title: string,
  text: string
): Promise<IndexedDocumentView> {
  const res = await fetch('/api/documents/text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, text }),
  });
  const data = await parseJsonResponse<{ document: IndexedDocumentView }>(res);
  return data.document;
}

export async function loadSampleDocument(): Promise<IndexedDocumentView> {
  const res = await fetch('/api/documents/sample', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await parseJsonResponse<{ document: IndexedDocumentView }>(res);
  return data.document;
}

export async function deleteDocumentById(docId: string): Promise<void> {
  const res = await fetch(`/api/documents/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });
  await parseJsonResponse<{ deleted: boolean }>(res);
}

export async function queryRagDocument(params: {
  docId: string;
  question: string;
  history: ChatTurn[];
}): Promise<QueryResponse> {
  const res = await fetch('/api/rag/query', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return parseJsonResponse<QueryResponse>(res);
}
