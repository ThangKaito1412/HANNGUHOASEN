import express from 'express';
import compression from 'compression';
import { createStore } from './server/store';
import { createApiRouter } from './server/api';
import { stripLeadingOrdinal } from './src/utils/speechText';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import dotenv from 'dotenv';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

dotenv.config();

function getAIClient() {
  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Khi mô hình chính quá tải (503/429) hoặc không có, tự thử mô hình dự phòng.
const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-flash-latest'];
type GenParams = Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'>;
async function generateWithFallback(ai: GoogleGenAI, params: GenParams) {
  let lastErr: unknown;
  for (const model of GEMINI_MODELS) {
    try {
      return await ai.models.generateContent({ ...params, model });
    } catch (e) {
      lastErr = e;
      const msg = String((e as Error)?.message || e);
      if (!/503|UNAVAILABLE|429|RESOURCE_EXHAUSTED|404|NOT_FOUND|overload|high demand/i.test(msg)) throw e;
    }
  }
  throw lastErr;
}

// Simple in-memory caches for fast repeated lookups and TTS playback
const ttsCache = new Map<string, string>();
const dictCache = new Map<string, unknown>();
const exampleCache = new Map<
  string,
  {
    hanzi: string;
    traditional: string;
    pinyin: string;
    meaningVi: string;
  }[]
>();

function decodeHtmlEntities(input: string): string {
  const namedMap: Record<string, string> = {
    '&aacute;': 'á',
    '&agrave;': 'à',
    '&eacute;': 'é',
    '&egrave;': 'è',
    '&iacute;': 'í',
    '&igrave;': 'ì',
    '&oacute;': 'ó',
    '&ograve;': 'ò',
    '&uacute;': 'ú',
    '&ugrave;': 'ù',
    '&uuml;': 'ü',
    '&Aacute;': 'Á',
    '&Agrave;': 'À',
    '&Eacute;': 'É',
    '&Egrave;': 'È',
    '&Oacute;': 'Ó',
    '&Ograve;': 'Ò',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&nbsp;': ' ',
  };
  let out = input.replace(/<[^>]+>/g, '');
  for (const [k, v] of Object.entries(namedMap)) {
    out = out.split(k).join(v);
  }
  out = out.replace(/&#(\d+);/g, (_m, dec) =>
    String.fromCharCode(parseInt(dec, 10))
  );
  out = out.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  return out.trim();
}

const VOICE_STYLE_PROFILES: Record<string, string> = {
  Kore: 'Speak in standard Mandarin Chinese (Putonghua) as a clear, articulate female Beijing teacher',
  Puck: 'Speak in standard Mandarin Chinese (Putonghua) as an energetic, friendly young male native speaker',
  Zephyr: 'Speak in standard Mandarin Chinese (Putonghua) as a soft, gentle, warm female speaker',
  Charon: 'Speak in standard Mandarin Chinese (Putonghua) as a deep, calm, mature male radio announcer',
  Fenrir: 'Speak in standard Mandarin Chinese (Putonghua) as a crisp, resonant male language instructor',
};

const VOICE_TTS_ENDPOINTS: Record<
  string,
  (encodedText: string, slow: boolean) => string[]
> = {
  // Kore: Standard articulate Beijing Female (Google zh-CN primary)
  Kore: (q, slow) => [
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=zh-CN&client=tw-ob&ttsspeed=${
      slow ? '0.24' : '1'
    }&q=${q}`,
    `https://fanyi.baidu.com/gettts?lan=zh&spd=${
      slow ? '3' : '5'
    }&source=web&text=${q}`,
  ],
  // Puck: Young natural Male (Baidu spd=6 base so 0.88x native resampling yields natural tempo + male pitch)
  Puck: (q, slow) => [
    `https://fanyi.baidu.com/gettts?lan=zh&spd=${
      slow ? '4' : '6'
    }&source=web&text=${q}`,
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=zh-CN&client=tw-ob&ttsspeed=${
      slow ? '0.24' : '1'
    }&q=${q}`,
  ],
  // Zephyr: Gentle warm Female (Baidu spd=4 base so 1.06x native resampling yields soft bright female timbre)
  Zephyr: (q, slow) => [
    `https://fanyi.baidu.com/gettts?lan=zh&spd=${
      slow ? '3' : '4'
    }&source=web&text=${q}`,
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=zh-TW&client=tw-ob&ttsspeed=${
      slow ? '0.24' : '1'
    }&q=${q}`,
  ],
  // Charon: Deep calm Male (Baidu spd=7 base so 0.83x native resampling yields warm baritone pitch)
  Charon: (q, slow) => [
    `https://fanyi.baidu.com/gettts?lan=zh&spd=${
      slow ? '4' : '7'
    }&source=web&text=${q}`,
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=zh-CN&client=tw-ob&ttsspeed=${
      slow ? '0.24' : '1'
    }&q=${q}`,
  ],
  // Fenrir: Crisp resonant Male instructor (Google zh-CN base with 0.89x native resampling)
  Fenrir: (q, slow) => [
    `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=zh-CN&client=tw-ob&ttsspeed=${
      slow ? '0.24' : '1'
    }&q=${q}`,
    `https://fanyi.baidu.com/gettts?lan=zh&spd=${
      slow ? '4' : '6'
    }&source=web&text=${q}`,
  ],
};

async function fetchMandarinAudioBase64(
  text: string,
  voiceName: string,
  slow: boolean
): Promise<{ base64: string; mimeType: string } | null> {
  const encoded = encodeURIComponent(text);
  const builder = VOICE_TTS_ENDPOINTS[voiceName] || VOICE_TTS_ENDPOINTS.Kore;
  const candidateUrls = builder(encoded, slow);

  for (const url of candidateUrls) {
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Accept: 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8',
        },
      });
      if (response.ok) {
        const arrayBuf = await response.arrayBuffer();
        if (arrayBuf.byteLength > 256) {
          const base64 = Buffer.from(arrayBuf).toString('base64');
          const contentType =
            response.headers.get('content-type') || 'audio/mpeg';
          return { base64, mimeType: contentType };
        }
      }
    } catch {
      // Try next candidate URL
    }
  }
  return null;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(compression());
  app.use(express.json({ limit: '2mb' }));

  // Behind a proxy (Render/Cloud Run): use real client IP for rate limiting
  app.set('trust proxy', 1);

  // Simple per-IP rate limit for API routes (protects the Gemini quota)
  const hits = new Map<string, { n: number; reset: number }>();
  app.use('/api', (req, res, next) => {
    const now = Date.now();
    const ip = req.ip || 'unknown';
    const rec = hits.get(ip);
    if (!rec || rec.reset < now) {
      hits.set(ip, { n: 1, reset: now + 60_000 });
      return next();
    }
    if (++rec.n > 60) {
      res.status(429).json({ error: 'Too many requests, please slow down.' });
      return;
    }
    next();
  });
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, 300_000).unref();

  // Tài khoản học viên, tiến độ, quản trị, nội dung sách theo quyền
  const store = await createStore();
  console.log(`Kho dữ liệu: ${store.kind}${store.kind === 'file' ? ' (CHƯA bền vững - hãy đặt DATABASE_URL)' : ''}`);
  app.use('/api', createApiRouter(store));
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    console.error(err);
    res.status(500).json({ error: 'Lỗi máy chủ, vui lòng thử lại.' });
  });

  // 1. Multi-Persona Mandarin Text-to-Speech Endpoint (Quota-free & Fast)
  app.post('/api/tts', async (req, res) => {
    try {
      const { text, voiceName = 'Kore', slow = false } = req.body as {
        text?: string;
        voiceName?: string;
        slow?: boolean;
      };

      if (!text || !text.trim()) {
        res.status(400).json({ error: 'Missing text for TTS' });
        return;
      }

      const validVoice = ['Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir'].includes(
        voiceName
      )
        ? voiceName
        : 'Kore';

      const cleanText = stripLeadingOrdinal(text.trim()).trim() || text.trim();
      const cacheKey = `${validVoice}:${slow ? 'slow' : 'normal'}:${cleanText}`;
      if (ttsCache.has(cacheKey)) {
        res.json({
          audioBase64: ttsCache.get(cacheKey),
          mimeType: 'audio/mpeg',
          voiceName: validVoice,
          cached: true,
        });
        return;
      }

      const fetched = await fetchMandarinAudioBase64(
        cleanText,
        validVoice,
        Boolean(slow)
      );

      if (fetched) {
        if (ttsCache.size > 500) {
          const firstKey = ttsCache.keys().next().value;
          if (firstKey) ttsCache.delete(firstKey);
        }
        ttsCache.set(cacheKey, fetched.base64);

        res.json({
          audioBase64: fetched.base64,
          mimeType: fetched.mimeType,
          voiceName: validVoice,
          cached: false,
        });
        return;
      }

      res.json({
        audioBase64: null,
        fallback: true,
        voiceName: validVoice,
      });
    } catch {
      res.json({
        audioBase64: null,
        fallback: true,
      });
    }
  });

  // 2. Specialized Contextual Dictionary Lookup Endpoint
  app.post('/api/dictionary', async (req, res) => {
    try {
      const { hanzi, pinyin, contextSentence, lessonTitle } = req.body as {
        hanzi?: string;
        pinyin?: string;
        contextSentence?: string;
        lessonTitle?: string;
      };

      if (!hanzi || !hanzi.trim()) {
        res.status(400).json({ error: 'Missing word to look up' });
        return;
      }

      const cacheKey = `${hanzi.trim()}:${contextSentence || ''}`;
      if (dictCache.has(cacheKey)) {
        res.json(dictCache.get(cacheKey));
        return;
      }

      const prompt = `Tra cứu chuyên sâu từ vựng tiếng Trung "${hanzi.trim()}" ${
        pinyin ? `(Pinyin: ${pinyin})` : ''
      } trong ngữ cảnh Giáo Trình Tiếng Trung Quyển 1 (${
        lessonTitle || 'Sơ cấp'
      }).
${contextSentence ? `Câu ngữ cảnh trong sách: "${contextSentence}"` : ''}
Hãy cung cấp thông tin từ điển chuyên dụng thật chi tiết, dễ hiểu cho người Việt học tiếng Trung.`;

      const ai = getAIClient();
      const response = await generateWithFallback(ai, {
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              hanzi: { type: Type.STRING },
              pinyin: {
                type: Type.STRING,
                description: 'Phiên âm Pinyin chuẩn có dấu thanh điệu',
              },
              sinoVietnamese: {
                type: Type.STRING,
                description: 'Âm Hán Việt chuẩn',
              },
              partOfSpeech: {
                type: Type.STRING,
                description: 'Từ loại (Danh từ, Động từ, Tính từ, Đại từ, Trợ từ, Lượng từ...)',
              },
              coreMeaningVi: {
                type: Type.STRING,
                description: 'Nghĩa tiếng Việt đầy đủ, rõ ràng',
              },
              contextualUsageVi: {
                type: Type.STRING,
                description:
                  'Giải thích cách dùng của từ trong ngữ cảnh cụ thể của bài học và cấu trúc thường đi kèm.',
              },
              radicalAndComponents: {
                type: Type.STRING,
                description:
                  'Phân tích bộ thủ và mẹo nhớ chữ Hán ngắn gọn, thú vị.',
              },
              synonymsAndRelated: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    hanzi: { type: Type.STRING },
                    pinyin: { type: Type.STRING },
                    meaningVi: { type: Type.STRING },
                    relationType: {
                      type: Type.STRING,
                      description: 'Đồng nghĩa / Trái nghĩa / Từ cùng chủ đề',
                    },
                    distinctionVi: {
                      type: Type.STRING,
                      description: 'Điểm giống hoặc khác nhau ngắn gọn',
                    },
                  },
                },
              },
              collocations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    hanzi: { type: Type.STRING },
                    pinyin: { type: Type.STRING },
                    meaningVi: { type: Type.STRING },
                  },
                },
              },
              examples: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    hanzi: { type: Type.STRING },
                    pinyin: { type: Type.STRING },
                    meaningVi: { type: Type.STRING },
                    contextLabel: { type: Type.STRING },
                  },
                },
              },
            },
            required: [
              'hanzi',
              'pinyin',
              'sinoVietnamese',
              'partOfSpeech',
              'coreMeaningVi',
              'contextualUsageVi',
              'radicalAndComponents',
              'synonymsAndRelated',
              'collocations',
              'examples',
            ],
          },
        },
      });

      const jsonText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(jsonText);
      dictCache.set(cacheKey, parsed);
      res.json(parsed);
    } catch (error: unknown) {
      const message =
        error instanceof Error ? error.message : 'Không thể tra cứu từ điển AI';
      console.error('Dictionary API Error:', message);
      res.status(500).json({ error: message });
    }
  });

  // 3. Bilingual Chinese–Vietnamese Example Sentences Lookup via URL (Tatoeba Corpus)
  app.get('/api/examples', async (req, res) => {
    try {
      const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!rawQ) {
        res.json({ examples: [] });
        return;
      }

      if (exampleCache.has(rawQ)) {
        res.json({ examples: exampleCache.get(rawQ), cached: true });
        return;
      }

      const url = `https://tatoeba.org/en/api_v0/search?from=cmn&to=vie&query=${encodeURIComponent(
        rawQ
      )}`;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3800);

      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
      });
      clearTimeout(timeoutId);

      if (!response.ok) {
        res.json({ examples: [] });
        return;
      }

      const data = (await response.json()) as {
        results?: {
          text?: string;
          transcriptions?: {
            script?: string;
            text?: string;
            html?: string;
          }[];
          translations?: {
            lang?: string;
            text?: string;
          }[][];
        }[];
      };

      const examples: {
        hanzi: string;
        traditional: string;
        pinyin: string;
        meaningVi: string;
      }[] = [];
      const seen = new Set<string>();

      for (const item of data.results || []) {
        const hanzi = (item.text || '').trim();
        if (!hanzi || seen.has(hanzi)) continue;

        const tradObj = (item.transcriptions || []).find(
          (t) => t.script === 'Hant'
        );
        const latnObj = (item.transcriptions || []).find(
          (t) => t.script === 'Latn'
        );
        const flatTranslations = (item.translations || []).flat();
        const vieObj = flatTranslations.find((tr) => tr && tr.lang === 'vie');

        if (!vieObj || !vieObj.text) continue;

        seen.add(hanzi);
        const traditional = (tradObj?.text || hanzi).trim();
        const pinyin = decodeHtmlEntities(
          latnObj?.html || latnObj?.text || ''
        );
        const meaningVi = vieObj.text.trim();

        examples.push({
          hanzi,
          traditional,
          pinyin,
          meaningVi,
        });

        if (examples.length >= 6) break;
      }

      if (exampleCache.size > 500) {
        const firstKey = exampleCache.keys().next().value;
        if (firstKey) exampleCache.delete(firstKey);
      }
      exampleCache.set(rawQ, examples);

      res.json({ examples, cached: false });
    } catch {
      res.json({ examples: [] });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(
      express.static(distPath, {
        maxAge: '1d',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
          else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      })
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer();
