import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  answerFromPassages,
  extractDocumentText,
  GENERATION_MODEL,
  RagError,
} from './src/server/ragEngine.ts';
import type { ChatTurn } from './src/types/rag.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB max upload size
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
        ? 'File is too large. Maximum supported size is 15 MB.'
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

  // Fallback server-side parser for PDFs/text if browser parsing ever needs assistance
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

      res.status(200).json({
        filename: file.originalname,
        mimeType: file.mimetype || 'text/plain',
        text,
        pageCount,
      });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Stateless RAG generation endpoint powered by Gemini
  app.post('/api/rag/query', async (req, res) => {
    try {
      const { filename, question, passages, history } = req.body as {
        filename?: string;
        question?: string;
        passages?: string[];
        history?: ChatTurn[];
      };

      if (!question || typeof question !== 'string' || !question.trim()) {
        res.status(400).json({ error: 'Please enter a question.' });
        return;
      }

      if (!Array.isArray(passages) || passages.length === 0) {
        res
          .status(400)
          .json({ error: 'Please upload a document before asking a question.' });
        return;
      }

      const answer = await answerFromPassages({
        filename: typeof filename === 'string' ? filename : 'Uploaded Document',
        question,
        passages,
        history: Array.isArray(history) ? history : [],
      });

      res.json({ answer });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  // Ensure unmatched /api/* routes always return clean JSON instead of HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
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
