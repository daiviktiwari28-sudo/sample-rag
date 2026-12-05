import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deleteDocument,
  extractDocumentText,
  GENERATION_MODEL,
  getDocumentView,
  indexDocument,
  listDocuments,
  queryDocument,
  RagError,
  SAMPLE_LECTURE_CONTENT,
  SAMPLE_LECTURE_FILENAME,
} from './src/server/ragEngine.ts';
import type { ChatTurn } from './src/types/rag.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB max upload size
  },
});

function handleRouteError(res: express.Response, err: unknown) {
  if (err instanceof RagError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'File is too large. Maximum supported size is 10 MB.'
        : err.message;
    res.status(400).json({ error: message });
    return;
  }
  const message =
    err instanceof Error ? err.message : 'An unexpected server error occurred.';
  res.status(500).json({ error: message });
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      generationModel: GENERATION_MODEL,
    });
  });

  app.get('/api/documents', (_req, res) => {
    res.json({ documents: listDocuments() });
  });

  app.get('/api/documents/:id', (req, res) => {
    const doc = getDocumentView(req.params.id);
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json({ document: doc });
  });

  app.post('/api/documents/upload', upload.single('file'), async (req, res) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please choose a file to upload.' });
        return;
      }

      const { text, pageCount } = await extractDocumentText(
        file.buffer,
        file.originalname,
        file.mimetype
      );

      const indexed = indexDocument({
        filename: file.originalname,
        mimeType: file.mimetype || 'text/plain',
        text,
        pageCount,
      });

      res.status(201).json({ document: indexed });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/documents/text', (req, res) => {
    try {
      const { title, text } = req.body as { title?: string; text?: string };

      if (!text || typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Please paste some text to preview.' });
        return;
      }

      const filename =
        typeof title === 'string' && title.trim()
          ? title.trim().endsWith('.txt') || title.trim().endsWith('.md')
            ? title.trim()
            : `${title.trim()}.txt`
          : 'Pasted_Notes.txt';

      const indexed = indexDocument({
        filename,
        mimeType: 'text/plain',
        text,
        pageCount: 1,
      });

      res.status(201).json({ document: indexed });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/documents/sample', (_req, res) => {
    try {
      const indexed = indexDocument({
        filename: SAMPLE_LECTURE_FILENAME,
        mimeType: 'text/markdown',
        text: SAMPLE_LECTURE_CONTENT,
        pageCount: 1,
      });

      res.status(201).json({ document: indexed });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/documents/:id', (req, res) => {
    const removed = deleteDocument(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json({ deleted: true });
  });

  app.post('/api/rag/query', async (req, res) => {
    try {
      const { docId, question, history } = req.body as {
        docId?: string;
        question?: string;
        history?: ChatTurn[];
      };

      if (!docId || typeof docId !== 'string') {
        res.status(400).json({ error: 'Please upload a document first.' });
        return;
      }
      if (!question || typeof question !== 'string' || !question.trim()) {
        res.status(400).json({ error: 'Please enter a question.' });
        return;
      }

      const result = await queryDocument({
        docId,
        question,
        history: Array.isArray(history) ? history : [],
      });

      res.json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err) {
        handleRouteError(res, err);
        return;
      }
      next();
    }
  );

  if (isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DocQuery server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
