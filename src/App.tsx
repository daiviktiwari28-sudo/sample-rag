import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { ChatPane } from './components/ChatPane';
import { DocumentPreviewPane } from './components/DocumentPreviewPane';
import { Header } from './components/Header';
import { UploadModal } from './components/UploadModal';
import {
  deleteDocumentById,
  fetchDocumentById,
  fetchDocuments,
  indexPastedText,
  loadSampleDocument,
  queryRagDocument,
  uploadDocumentFile,
} from './services/api';
import type {
  ChatMessage,
  DocumentSummary,
  IndexedDocumentView,
  SourceExcerpt,
} from './types/rag';

export default function App() {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [activeDoc, setActiveDoc] = useState<IndexedDocumentView | null>(null);
  const [chatByDoc, setChatByDoc] = useState<Record<string, ChatMessage[]>>({});
  const [highlightedSources, setHighlightedSources] = useState<SourceExcerpt[]>([]);
  const [highlightTrigger, setHighlightTrigger] = useState(0);

  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isQuerying, setIsQuerying] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const list = await fetchDocuments();
        if (!mounted || list.length === 0) return;
        setDocuments(list);
        const first = await fetchDocumentById(list[0].id);
        if (mounted) {
          setActiveDoc(first);
        }
      } catch {
        // No active documents yet
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const activateNewDocument = useCallback((doc: IndexedDocumentView) => {
    setActiveDoc(doc);
    setDocuments((prev) => {
      const summary: DocumentSummary = {
        id: doc.id,
        filename: doc.filename,
        mimeType: doc.mimeType,
        wordCount: doc.wordCount,
        pageCount: doc.pageCount,
        createdAt: doc.createdAt,
      };
      return [summary, ...prev.filter((d) => d.id !== doc.id)];
    });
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
      const indexed = await uploadDocumentFile(file);
      activateNewDocument(indexed);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not upload this file.';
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
      const indexed = await indexPastedText(title, text);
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
      const indexed = await loadSampleDocument();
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

  const handleSelectDocument = async (docId: string) => {
    if (activeDoc?.id === docId) return;
    setBannerError(null);
    try {
      const doc = await fetchDocumentById(docId);
      setActiveDoc(doc);
      setHighlightedSources([]);
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : 'Could not open document.'
      );
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    setBannerError(null);
    try {
      await deleteDocumentById(docId);
      const remaining = documents.filter((d) => d.id !== docId);
      setDocuments(remaining);
      setChatByDoc((prev) => {
        const next = { ...prev };
        delete next[docId];
        return next;
      });
      setHighlightedSources([]);

      if (remaining.length > 0) {
        const nextDoc = await fetchDocumentById(remaining[0].id);
        setActiveDoc(nextDoc);
      } else {
        setActiveDoc(null);
      }
    } catch (err) {
      setBannerError(
        err instanceof Error ? err.message : 'Could not remove document.'
      );
    }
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
      const result = await queryRagDocument({
        docId,
        question,
        history: historyForApi,
      });

      const assistantMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: result.answer,
        timestamp: new Date().toISOString(),
        sources: result.sources,
      };

      setChatByDoc((prev) => ({
        ...prev,
        [docId]: [...(prev[docId] ?? []), assistantMsg],
      }));

      setHighlightedSources(result.sources);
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
              documents={documents}
              activeDoc={activeDoc}
              highlightedSources={highlightedSources}
              highlightTrigger={highlightTrigger}
              isUploading={isUploading}
              onSelectDocument={(id) => void handleSelectDocument(id)}
              onDeleteDocument={(id) => void handleDeleteDocument(id)}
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
