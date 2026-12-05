import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  FileText,
  Loader2,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  DocumentSummary,
  IndexedDocumentView,
  SourceExcerpt,
} from '../types/rag';

interface DocumentPreviewPaneProps {
  documents: DocumentSummary[];
  activeDoc: IndexedDocumentView | null;
  highlightedSources: SourceExcerpt[];
  highlightTrigger: number;
  isUploading: boolean;
  onSelectDocument: (docId: string) => void;
  onDeleteDocument: (docId: string) => void;
  onOpenUpload: () => void;
  onUploadFileDirect: (file: File) => Promise<void>;
  onLoadSample: () => Promise<void>;
  onClearHighlight: () => void;
}

interface TextSegment {
  text: string;
  isSource: boolean;
  isFirstSource: boolean;
  isSearchMatch: boolean;
}

function buildSegments(
  fullText: string,
  sources: SourceExcerpt[],
  searchTerm: string
): TextSegment[] {
  const length = fullText.length;
  if (length === 0) return [];

  const boundaries = new Set<number>([0, length]);
  for (const s of sources) {
    const start = Math.max(0, Math.min(length, s.startOffset));
    const end = Math.max(start, Math.min(length, s.endOffset));
    boundaries.add(start);
    boundaries.add(end);
  }

  const trimmedSearch = searchTerm.trim().toLowerCase();
  const searchRanges: Array<[number, number]> = [];
  if (trimmedSearch.length >= 2) {
    const lowerText = fullText.toLowerCase();
    let idx = 0;
    while (idx < length) {
      const found = lowerText.indexOf(trimmedSearch, idx);
      if (found === -1) break;
      const end = found + trimmedSearch.length;
      searchRanges.push([found, end]);
      boundaries.add(found);
      boundaries.add(end);
      idx = end;
    }
  }

  const primarySource = sources[0] ?? null;
  const sortedPoints = Array.from(boundaries).sort((a, b) => a - b);
  const segments: TextSegment[] = [];

  for (let i = 0; i < sortedPoints.length - 1; i++) {
    const segStart = sortedPoints[i];
    const segEnd = sortedPoints[i + 1];
    if (segEnd <= segStart) continue;

    const isSource = sources.some(
      (s) => segStart >= s.startOffset && segEnd <= s.endOffset
    );
    const isFirstSource =
      primarySource !== null &&
      segStart >= primarySource.startOffset &&
      segEnd <= primarySource.endOffset;
    const isSearchMatch = searchRanges.some(
      ([sStart, sEnd]) => segStart >= sStart && segEnd <= sEnd
    );

    segments.push({
      text: fullText.slice(segStart, segEnd),
      isSource,
      isFirstSource,
      isSearchMatch,
    });
  }

  return segments;
}

export function DocumentPreviewPane({
  documents,
  activeDoc,
  highlightedSources,
  highlightTrigger,
  isUploading,
  onSelectDocument,
  onDeleteDocument,
  onOpenUpload,
  onUploadFileDirect,
  onLoadSample,
  onClearHighlight,
}: DocumentPreviewPaneProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (highlightedSources.length === 0 || highlightTrigger === 0) return;
    const timer = window.setTimeout(() => {
      const el = previewContainerRef.current?.querySelector(
        '[data-primary-source="true"]'
      );
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 50);
    return () => window.clearTimeout(timer);
  }, [highlightedSources, highlightTrigger]);

  const segments = useMemo(() => {
    if (!activeDoc) return [];
    return buildSegments(activeDoc.text, highlightedSources, searchQuery);
  }, [activeDoc, highlightedSources, searchQuery]);

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !isUploading) {
      await onUploadFileDirect(file);
    }
  };

  if (!activeDoc) {
    return (
      <section className="flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden min-h-[520px] lg:h-[calc(100vh-5.5rem)]">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h1 className="text-sm font-semibold text-slate-900">
            Document Preview
          </h1>
          <span className="text-xs text-slate-500">No file uploaded</span>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`flex-1 flex flex-col items-center justify-center p-8 text-center transition-colors ${
            isDragging ? 'bg-blue-50/60' : 'bg-white'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.txt,.md,.markdown,.csv,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void onUploadFileDirect(file);
              e.target.value = '';
            }}
          />

          {isUploading ? (
            <div className="space-y-3 max-w-sm">
              <Loader2 className="w-7 h-7 text-blue-600 animate-spin mx-auto" />
              <p className="text-base font-semibold text-slate-900">
                Opening your document...
              </p>
            </div>
          ) : (
            <div className="max-w-md space-y-5">
              <div className="mx-auto w-12 h-12 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-700">
                <FileText className="w-5 h-5" />
              </div>

              <div className="space-y-2">
                <h2 className="text-lg font-semibold text-slate-900 text-balance">
                  Upload a document to get started
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Drop a PDF, TXT, or Markdown file here to read it and ask questions directly about its contents.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>Choose File</span>
                </button>
                <button
                  type="button"
                  onClick={() => void onLoadSample()}
                  className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <BookOpen className="w-4 h-4" />
                  <span>Try Sample Notes</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenUpload}
                  className="px-3 py-2.5 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Paste text
                </button>
              </div>

              <p className="text-xs text-slate-400">
                Supports PDF, TXT, MD, CSV, and JSON files up to 10 MB
              </p>
            </div>
          )}
        </div>
      </section>
    );
  }

  let markedPrimaryAnchor = false;

  return (
    <section className="flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden min-h-[520px] lg:h-[calc(100vh-5.5rem)]">
      {/* Document Header */}
      <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
            {documents.length > 1 ? (
              <select
                aria-label="Select document"
                value={activeDoc.id}
                onChange={(e) => onSelectDocument(e.target.value)}
                className="text-sm font-semibold text-slate-900 bg-transparent border-0 pr-5 py-0.5 focus:outline-none rounded truncate max-w-[220px] sm:max-w-[280px] cursor-pointer"
              >
                {documents.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.filename}
                  </option>
                ))}
              </select>
            ) : (
              <h1
                title={activeDoc.filename}
                className="text-sm font-semibold text-slate-900 truncate max-w-[240px] sm:max-w-[300px]"
              >
                {activeDoc.filename}
              </h1>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>{activeDoc.wordCount.toLocaleString()} words</span>
            {activeDoc.pageCount > 1 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{activeDoc.pageCount} pages</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative w-40 sm:w-48">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Find in document"
              className="w-full pl-8 pr-7 py-1.5 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-blue-600"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => onDeleteDocument(activeDoc.id)}
            title="Remove document"
            aria-label={`Remove ${activeDoc.filename}`}
            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors shrink-0 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {highlightedSources.length > 0 && (
        <div className="px-5 py-2 border-b border-blue-100 bg-blue-50/70 flex items-center justify-between gap-3 text-xs text-blue-900">
          <span>Showing relevant part used for the answer</span>
          <button
            type="button"
            onClick={onClearHighlight}
            className="font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Clear highlight
          </button>
        </div>
      )}

      {/* Readable Document Body */}
      <div
        ref={previewContainerRef}
        className="flex-1 overflow-y-auto px-6 py-5"
      >
        <div className="text-[15px] leading-[1.75] text-slate-800 whitespace-pre-wrap break-words max-w-[70ch]">
          {segments.map((seg, idx) => {
            let primaryAttr: 'true' | undefined;
            if (seg.isFirstSource && !markedPrimaryAnchor) {
              markedPrimaryAnchor = true;
              primaryAttr = 'true';
            }

            if (seg.isSearchMatch) {
              return (
                <mark
                  key={idx}
                  data-primary-source={primaryAttr}
                  className="bg-amber-200/90 text-slate-950 rounded-xs px-0.5"
                >
                  {seg.text}
                </mark>
              );
            }

            if (seg.isSource) {
              return (
                <mark
                  key={idx}
                  data-primary-source={primaryAttr}
                  className="bg-blue-100/80 text-slate-950 rounded-xs"
                >
                  {seg.text}
                </mark>
              );
            }

            return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
          })}
        </div>
      </div>
    </section>
  );
}
