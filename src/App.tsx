import { useCallback, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { ChatPane } from './components/ChatPane';
import { DocumentPreviewPane } from './components/DocumentPreviewPane';
import { Header } from './components/Header';
import { UploadModal } from './components/UploadModal';
import {
  createLocalDocument,
  parseFileInBrowser,
  retrievePassagesForQuestion,
  SAMPLE_LECTURE_CONTENT,
  SAMPLE_LECTURE_FILENAME,
  type LocalIndexedDocument,
} from './lib/documentRetrieval';
import {
  parseFileOnServerFallback,
  queryGeminiWithPassages,
} from './services/api';
import type { ChatMessage, DocumentSummary, SourceExcerpt } from './types/rag';

export default function App() {
  const [documents, setDocuments] = useState<LocalIndexedDocument[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [chatByDoc, setChatByDoc] = useState<Record<string, ChatMessage[]>>({});
  const [highlightedSources, setHighlightedSources] = useState<SourceExcerpt[]>([]);
  const [highlightTrigger, setHighlightTrigger] = useState(0);

  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isQuerying, setIsQuerying] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const activeDoc =
    documents.find((d) => d.id === activeDocId) ?? documents[0] ?? null;

  const activateNewDocument = useCallback((doc: LocalIndexedDocument) => {
    setDocuments((prev) => [doc, ...prev.filter((d) => d.id !== doc.id)]);
    setActiveDocId(doc.id);
    setHighlightedSources([]);
    setIsUploadModalOpen(false);
    setUploadError(null);
    setBannerError(null);
  }, []);

  const handleUploadFile = async (file: File) => {
    setIsUploading(true);
    setUploadError(null);
    setBannerError(null);
    try {
      let extracted: { text: string; pageCount: number };
      try {
        extracted = await parseFileInBrowser(file);
      } catch (browserErr) {
        const isPdf =
          file.type === 'application/pdf' ||
          file.name.toLowerCase().endsWith('.pdf');
        if (
          isPdf &&
          !(
            browserErr instanceof Error &&
            browserErr.message.includes('No selectable text')
          )
        ) {
          extracted = await parseFileOnServerFallback(file);
        } else {
          throw browserErr;
        }
      }

      const indexed = createLocalDocument({
        filename: file.name,
        mimeType: file.type || 'text/plain',
        text: extracted.text,
        pageCount: extracted.pageCount,
      });
      activateNewDocument(indexed);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not open this file.';
      setUploadError(message);
      if (!isUploadModalOpen) {
        setBannerError(message);
      }
    } finally {
      setIsUploading(false);
    }
  };

  const handleIndexText = async (title: string, text: string) => {
    setIsUploading(true);
    setUploadError(null);
    setBannerError(null);
    try {
      const cleanTitle = title.trim();
      const filename = cleanTitle
        ? cleanTitle.endsWith('.txt') || cleanTitle.endsWith('.md')
          ? cleanTitle
          : `${cleanTitle}.txt`
        : 'Pasted_Notes.txt';

      const indexed = createLocalDocument({
        filename,
        mimeType: 'text/plain',
        text,
        pageCount: 1,
      });
      activateNewDocument(indexed);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not load pasted text.';
      setUploadError(message);
    } finally {
      setIsUploading(false);
    }
  };

  const handleLoadSample = async () => {
    setIsUploading(true);
    setUploadError(null);
    setBannerError(null);
    try {
      const indexed = createLocalDocument({
        filename: SAMPLE_LECTURE_FILENAME,
        mimeType: 'text/markdown',
        text: SAMPLE_LECTURE_CONTENT,
        pageCount: 1,
      });
      activateNewDocument(indexed);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not load sample notes.';
      setUploadError(message);
      if (!isUploadModalOpen) {
        setBannerError(message);
      }
    } finally {
      setIsUploading(false);
    }
  };

  const handleSelectDocument = (docId: string) => {
    if (activeDoc?.id === docId) return;
    setActiveDocId(docId);
    setHighlightedSources([]);
  };

  const handleDeleteDocument = (docId: string) => {
    setDocuments((prev) => {
      const remaining = prev.filter((d) => d.id !== docId);
      setActiveDocId(remaining[0]?.id ?? null);
      return remaining;
    });
    setChatByDoc((prev) => {
      const next = { ...prev };
      delete next[docId];
      return next;
    });
    setHighlightedSources([]);
  };

  const handleSendQuestion = async (question: string) => {
    if (!activeDoc || isQuerying) return;
    const docId = activeDoc.id;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: question,
      timestamp: new Date().toISOString(),
    };

    const existingMessages = chatByDoc[docId] ?? [];
    const historyForApi = existingMessages
      .filter((m) => !m.error)
      .slice(-4)
      .map((m) => ({ role: m.role, content: m.content }));

    setChatByDoc((prev) => ({
      ...prev,
      [docId]: [...(prev[docId] ?? []), userMsg],
    }));
    setIsQuerying(true);

    try {
      const retrievedSources = retrievePassagesForQuestion(activeDoc, question);

      const answer = await queryGeminiWithPassages({
        filename: activeDoc.filename,
        question,
        passages: retrievedSources.map((s) => s.text),
        history: historyForApi,
      });

      const highlightList = retrievedSources.slice(0, 3);
      const assistantMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: answer,
        timestamp: new Date().toISOString(),
        sources: highlightList,
      };

      setChatByDoc((prev) => ({
        ...prev,
        [docId]: [...(prev[docId] ?? []), assistantMsg],
      }));

      setHighlightedSources(highlightList);
      setHighlightTrigger((t) => t + 1);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Could not get an answer right now. Please try again.';
      const errorMsg: ChatMessage = {
        id: `error-${Date.now()}`,
        role: 'assistant',
        content: message,
        timestamp: new Date().toISOString(),
        error: true,
      };
      setChatByDoc((prev) => ({
        ...prev,
        [docId]: [...(prev[docId] ?? []), errorMsg],
      }));
    } finally {
      setIsQuerying(false);
    }
  };

  const handleClearChat = () => {
    if (!activeDoc) return;
    setChatByDoc((prev) => ({ ...prev, [activeDoc.id]: [] }));
    setHighlightedSources([]);
  };

  const handleHighlightSources = (sources: SourceExcerpt[]) => {
    setHighlightedSources(sources);
    setHighlightTrigger((t) => t + 1);
  };

  const documentSummaries: DocumentSummary[] = documents.map((d) => ({
    id: d.id,
    filename: d.filename,
    mimeType: d.mimeType,
    wordCount: d.wordCount,
    pageCount: d.pageCount,
    createdAt: d.createdAt,
  }));

  const activeMessages = activeDoc ? (chatByDoc[activeDoc.id] ?? []) : [];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <Header
        onOpenUpload={() => {
          setUploadError(null);
          setIsUploadModalOpen(true);
        }}
      />

      {bannerError && (
        <div className="max-w-[1440px] w-full mx-auto px-4 sm:px-6 pt-4">
          <div
            role="alert"
            className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
              <span className="truncate">{bannerError}</span>
            </div>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              aria-label="Dismiss error"
              className="p-1 text-red-600 hover:text-red-900 cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-4">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          <div className="lg:col-span-6">
            <DocumentPreviewPane
              documents={documentSummaries}
              activeDoc={activeDoc}
              highlightedSources={highlightedSources}
              highlightTrigger={highlightTrigger}
              isUploading={isUploading}
              onSelectDocument={handleSelectDocument}
              onDeleteDocument={handleDeleteDocument}
              onOpenUpload={() => {
                setUploadError(null);
                setIsUploadModalOpen(true);
              }}
              onUploadFileDirect={handleUploadFile}
              onLoadSample={handleLoadSample}
              onClearHighlight={() => setHighlightedSources([])}
            />
          </div>

          <div className="lg:col-span-6">
            <ChatPane
              activeDoc={activeDoc}
              messages={activeMessages}
              isQuerying={isQuerying}
              onSendQuestion={handleSendQuestion}
              onClearChat={handleClearChat}
              onHighlightSources={handleHighlightSources}
            />
          </div>
        </div>
      </main>

      <UploadModal
        isOpen={isUploadModalOpen}
        isUploading={isUploading}
        error={uploadError}
        onClose={() => setIsUploadModalOpen(false)}
        onUploadFile={handleUploadFile}
        onIndexText={handleIndexText}
        onLoadSample={handleLoadSample}
        onClearError={() => setUploadError(null)}
      />
    </div>
  );
}
