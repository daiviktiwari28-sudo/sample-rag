export interface SourceExcerpt {
  id: string;
  text: string;
  startOffset: number;
  endOffset: number;
}

export interface DocumentSummary {
  id: string;
  filename: string;
  mimeType: string;
  wordCount: number;
  pageCount: number;
  createdAt: string;
}

export interface IndexedDocumentView extends DocumentSummary {
  text: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface QueryResponse {
  answer: string;
  sources: SourceExcerpt[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  sources?: SourceExcerpt[];
  error?: boolean;
}
