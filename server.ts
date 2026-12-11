import "dotenv/config";
import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer, WebSocket } from "ws";
import { buildZipArchive, generateLuminaIconPng } from "./src/utils/zipBuilder";
import {
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
  Type,
} from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";

const sharedHttpOptions = {
  headers: {
    "User-Agent": "aistudio-build",
  },
};

function getApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY;
}

const ai = new GoogleGenAI({
  apiKey: getApiKey(),
  httpOptions: sharedHttpOptions,
});

// Live API (BidiGenerateContent) and /voices require v1beta (SDK 3.0+ defaults to v1).
const liveAi = new GoogleGenAI({
  apiKey: getApiKey(),
  apiVersion: "v1beta",
  httpOptions: sharedHttpOptions,
});

// TTS speechMetadata and speechConfig require v1beta.
const ttsAi = new GoogleGenAI({
  apiKey: getApiKey(),
  apiVersion: "v1beta",
  httpOptions: sharedHttpOptions,
});

function formatApiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("API_KEY_INVALID") || msg.includes("PERMISSION_DENIED") || msg.includes("403")) {
    return {
      status: 403,
      message: "Khóa API Gemini không hợp lệ hoặc chưa có quyền truy cập. Vui lòng kiểm tra trong Settings > Secrets.",
    };
  }
  if (msg.includes("RESOURCE_EXHAUSTED") || msg.includes("429")) {
    return {
      status: 429,
      message:
        "Đang chạm giới hạn tốc độ gọi API miễn phí (429). Bạn vẫn dùng bình thường sau ~30–60 giây, hoặc chọn khóa API có bật thanh toán trong Settings > Secrets để tăng hạn mức.",
    };
  }
  return {
    status: 500,
    message: msg || "Lỗi kết nối máy chủ AI.",
  };
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes("RESOURCE_EXHAUSTED") ||
        msg.includes("429") ||
        msg.includes("503") ||
        msg.includes("UNAVAILABLE");
      if (!isTransient || attempt >= maxRetries) {
        throw err;
      }
      const delayMs = 1500 * Math.pow(2, attempt);
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

interface IncomingSubtitleCue {
  id: string;
  startMs: number;
  endMs: number;
  speaker?: string;
  sourceText: string;
  translatedText: string;
}

async function startServer() {
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "40mb" }));

  // Allow Chrome Extension (chrome-extension://) and cross-origin requests to /api/* with credentials
  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
    } else {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      return res.sendStatus(204);
    }
    next();
  });

  // Health endpoint
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, hasApiKey: Boolean(getApiKey()) });
  });

  // List available preset voices from Gemini Live / TTS
  app.get("/api/voices", async (_req, res) => {
    if (!getApiKey()) {
      return res.status(503).json({
        error: "Chưa cấu hình GEMINI_API_KEY trong Settings > Secrets.",
      });
    }
    try {
      const { voices = [] } = await liveAi.voices.list({
        type: ["prebuilt"],
        page_size: 40,
      });
      res.json({
        voices: voices.map((v) => ({
          id: v.id,
          displayName: v.display_name || v.id,
          description: v.description || "",
          gender: v.gender || "",
          languageCode: v.language_code || "",
          accent: v.accent || "",
        })),
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Transcribe uploaded audio/video clip and generate timed bilingual subtitle cues
  app.post("/api/transcribe-translate", async (req, res) => {
    if (!getApiKey()) {
      return res.status(503).json({
        error: "Chưa cấu hình GEMINI_API_KEY trong Settings > Secrets.",
      });
    }

    const {
      audioBase64,
      mimeType,
      sourceLanguage = "auto",
      targetLanguage = "vi",
      durationMs = 30000,
      glossary = "",
    } = req.body as {
      audioBase64?: string;
      mimeType?: string;
      sourceLanguage?: string;
      targetLanguage?: string;
      durationMs?: number;
      glossary?: string;
    };

    if (!audioBase64 || !mimeType) {
      return res.status(400).json({ error: "Thiếu dữ liệu âm thanh để nhận diện." });
    }

    try {
      // Step 1: Transcribe audio using gemini-3.5-transcribe
      const transcribeResp = await ai.models.generateContent({
        model: "gemini-3.5-transcribe",
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            {
              text:
                sourceLanguage && sourceLanguage !== "auto"
                  ? `Transcribe this audio accurately in ${sourceLanguage} with clear sentence boundaries.`
                  : "Transcribe this audio accurately with clear sentence boundaries and speaker turns if multiple speakers exist.",
            },
          ],
        },
      });

      const rawTranscript = (transcribeResp.text ?? "").trim();
      if (!rawTranscript) {
        return res.status(422).json({
          error: "Không phát hiện giọng nói rõ ràng trong tệp media đã tải lên.",
        });
      }

      // Step 2: Segment into timed subtitle cues and translate naturally for dubbing with gemini-4-hydrogen
      const safeDurationMs = Math.max(4000, Math.min(Number(durationMs) || 30000, 3600000));
      const alignmentPrompt = [
        `You are a professional video subtitler and dubbing translator.`,
        `Total media duration is ${safeDurationMs} ms.`,
        `Target language code: ${targetLanguage}.`,
        glossary ? `Preserve glossary terms accurately: ${glossary}.` : "",
        `Split the following transcript into concise, natural subtitle cues distributed realistically across 0 to ${safeDurationMs} ms (each cue 2.0s–6.5s, non-overlapping, startMs < endMs <= ${safeDurationMs}).`,
        `Translate each cue naturally into target language "${targetLanguage}" so spoken dubbing matches the timing comfortably.`,
        `Transcript:\n${rawTranscript}`,
      ]
        .filter(Boolean)
        .join("\n");

      const structuredResp = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: alignmentPrompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                startMs: { type: Type.INTEGER, description: "Start timestamp in milliseconds" },
                endMs: { type: Type.INTEGER, description: "End timestamp in milliseconds" },
                speaker: { type: Type.STRING, description: "Speaker label e.g. Người nói 1" },
                sourceText: { type: Type.STRING, description: "Original transcript sentence" },
                translatedText: { type: Type.STRING, description: "Natural dubbed translation" },
              },
              required: ["startMs", "endMs", "sourceText", "translatedText"],
            },
          },
        },
      });

      const parsed = JSON.parse((structuredResp.text ?? "[]").trim()) as Array<{
        startMs: number;
        endMs: number;
        speaker?: string;
        sourceText: string;
        translatedText: string;
      }>;

      const cues = parsed.map((item, idx) => {
        const startMs = Math.max(0, Math.round(item.startMs));
        const endMs = Math.max(startMs + 800, Math.round(item.endMs));
        return {
          id: `cue-${Date.now()}-${idx}`,
          startMs,
          endMs,
          speaker: item.speaker || "Người nói 1",
          sourceText: item.sourceText.trim(),
          translatedText: item.translatedText.trim(),
        };
      });

      res.json({ rawTranscript, cues });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Batch translate or re-translate existing subtitle cues
  app.post("/api/translate-subtitles", async (req, res) => {
    if (!getApiKey()) {
      return res.status(503).json({
        error: "Chưa cấu hình GEMINI_API_KEY trong Settings > Secrets.",
      });
    }

    const {
      cues,
      sourceLanguage = "auto",
      targetLanguage = "vi",
      style = "Tự nhiên, mạch lạc, phù hợp lồng tiếng",
      glossary = "",
    } = req.body as {
      cues?: IncomingSubtitleCue[];
      sourceLanguage?: string;
      targetLanguage?: string;
      style?: string;
      glossary?: string;
    };

    if (!Array.isArray(cues) || cues.length === 0) {
      return res.status(400).json({ error: "Danh sách phụ đề trống." });
    }

    try {
      const compactInput = cues.map((c) => ({
        id: c.id,
        durationSec: Number(((c.endMs - c.startMs) / 1000).toFixed(2)),
        sourceText: c.sourceText,
      }));

      const prompt = [
        `Translate the following video subtitle cues from "${sourceLanguage}" into target language code "${targetLanguage}".`,
        `Dubbing voice tone/style: ${style}.`,
        glossary ? `Glossary terms to keep consistent: ${glossary}.` : "",
        `Keep each translated line natural to speak within its durationSec while preserving exact meaning and nuance.`,
        `Input JSON:\n${JSON.stringify(compactInput)}`,
      ]
        .filter(Boolean)
        .join("\n");

      const response = await ai.models.generateContent({
        model: "gemini-4-hydrogen",
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                translatedText: { type: Type.STRING },
              },
              required: ["id", "translatedText"],
            },
          },
        },
      });

      const translatedList = JSON.parse((response.text ?? "[]").trim()) as Array<{
        id: string;
        translatedText: string;
      }>;
      const map = new Map(translatedList.map((item) => [item.id, item.translatedText]));

      const updatedCues = cues.map((c) => ({
        ...c,
        translatedText: map.get(c.id)?.trim() || c.translatedText,
      }));

      res.json({ cues: updatedCues });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Synthesize natural dubbing voice for a subtitle segment via gemini-3.8-flash-lite-tts
  app.post("/api/dub-segment", async (req, res) => {
    if (!getApiKey()) {
      return res.status(503).json({
        error: "Chưa cấu hình GEMINI_API_KEY trong Settings > Secrets.",
      });
    }

    const {
      text,
      voiceName = "Kore",
      style = "Natural, clear, expressive studio voiceover",
    } = req.body as {
      text?: string;
      voiceName?: string;
      style?: string;
    };

    const cleanText = (text ?? "").trim();
    if (!cleanText) {
      return res.status(400).json({ error: "Nội dung cần lồng tiếng không được để trống." });
    }

    try {
      const response = await withRetry(() =>
        ttsAi.models.generateContent({
          model: "gemini-3.8-flash-lite-tts",
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: cleanText,
                  ...(style
                    ? {
                        speechMetadata: {
                          style,
                        },
                      }
                    : {}),
                },
              ],
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: voiceName === "mirror" ? "Kore" : voiceName,
                },
              },
            },
          },
        })
      );

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

      if (!base64Audio) {
        return res.status(502).json({
          error: "Mô hình TTS không trả về dữ liệu âm thanh.",
        });
      }

      // Unary response from gemini-3.8-flash-lite-tts is a complete 24kHz mono 16-bit WAV file.
      res.json({
        audioBase64: base64Audio,
        mimeType: "audio/wav",
      });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Fast Rolling Pre-Buffer Endpoint: Transcribe + Translate + Parallel TTS for a 15-20s video slice
  app.post("/api/process-rolling-chunk", async (req, res) => {
    if (!getApiKey()) {
      return res.status(503).json({
        error: "Chưa cấu hình GEMINI_API_KEY trong Settings > Secrets.",
      });
    }

    const {
      audioBase64,
      mimeType = "audio/wav",
      chunkStartMs = 0,
      chunkDurationMs = 20000,
      sourceLanguage = "auto",
      targetLanguage = "vi",
      voiceName = "Kore",
      dubbingStyle = "Tự nhiên, mạch lạc, phù hợp lồng tiếng video",
      glossary = "",
    } = req.body as {
      audioBase64?: string;
      mimeType?: string;
      chunkStartMs?: number;
      chunkDurationMs?: number;
      sourceLanguage?: string;
      targetLanguage?: string;
      voiceName?: string;
      dubbingStyle?: string;
      glossary?: string;
    };

    if (!audioBase64) {
      return res.status(400).json({ error: "Thiếu dữ liệu âm thanh cho phân đoạn cuốn chiếu." });
    }

    try {
      const safeStartMs = Math.max(0, Math.round(Number(chunkStartMs) || 0));
      const safeDurationMs = Math.max(3000, Math.min(Number(chunkDurationMs) || 20000, 45000));

      // 1. Transcribe the compact 15-20s WAV slice
      const transcribeResp = await withRetry(() =>
        ai.models.generateContent({
          model: "gemini-3.5-transcribe",
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType,
                  data: audioBase64,
                },
              },
              {
                text:
                  sourceLanguage && sourceLanguage !== "auto"
                    ? `Transcribe all spoken dialogue in this ${Math.round(safeDurationMs / 1000)}s audio clip accurately in ${sourceLanguage}. If there is only music or silence with no speech, return an empty string.`
                    : `Transcribe all spoken dialogue in this ${Math.round(safeDurationMs / 1000)}s audio clip accurately. If there is only music or silence with no speech, return an empty string.`,
              },
            ],
          },
        })
      );

      const rawTranscript = (transcribeResp.text ?? "").trim();
      if (!rawTranscript || rawTranscript.length < 2) {
        return res.json({ rawTranscript: "", cues: [] });
      }

      // 2. Align & naturally translate into target language with Gemini 4 Hydrogen (LOW thinking for speed)
      const alignmentPrompt = [
        `You are a professional dubbing translator for movies and YouTube videos.`,
        `This clip duration is ${safeDurationMs} ms (local offsets from 0 to ${safeDurationMs} ms).`,
        `Target language code: ${targetLanguage}.`,
        `Dubbing voice style: ${dubbingStyle}.`,
        glossary ? `Preserve glossary terms accurately: ${glossary}.` : "",
        `Split the transcript into 1 to 5 concise, natural spoken dubbing cues across 0..${safeDurationMs} ms (non-overlapping, startMs < endMs <= ${safeDurationMs}).`,
        `Translate naturally into "${targetLanguage}" so the spoken length fits comfortably inside each cue window.`,
        `Transcript:\n${rawTranscript}`,
      ]
        .filter(Boolean)
        .join("\n");

      const structuredResp = await withRetry(() =>
        ai.models.generateContent({
          model: "gemini-4-hydrogen",
          contents: alignmentPrompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  startMs: { type: Type.INTEGER },
                  endMs: { type: Type.INTEGER },
                  speaker: { type: Type.STRING },
                  sourceText: { type: Type.STRING },
                  translatedText: { type: Type.STRING },
                },
                required: ["startMs", "endMs", "sourceText", "translatedText"],
              },
            },
          },
        })
      );

      const parsed = JSON.parse((structuredResp.text ?? "[]").trim()) as Array<{
        startMs: number;
        endMs: number;
        speaker?: string;
        sourceText: string;
        translatedText: string;
      }>;

      const baseCues = parsed
        .filter((item) => item.translatedText?.trim() || item.sourceText?.trim())
        .map((item, idx) => {
          const localStart = Math.max(0, Math.min(safeDurationMs - 400, Math.round(item.startMs)));
          const localEnd = Math.max(
            localStart + 600,
            Math.min(safeDurationMs, Math.round(item.endMs))
          );
          return {
            id: `cue-roll-${safeStartMs}-${idx}-${Date.now()}`,
            startMs: safeStartMs + localStart,
            endMs: safeStartMs + localEnd,
            speaker: item.speaker || "Người nói 1",
            sourceText: (item.sourceText || "").trim(),
            translatedText: (item.translatedText || item.sourceText || "").trim(),
            dubAudioBase64: undefined as string | undefined,
          };
        });

      // 3. Synthesize natural TTS with controlled 2-way concurrency for speed + rate-limit safety
      const resolvedVoice = voiceName === "mirror" ? "Kore" : voiceName;
      const concurrency = 2;
      let cursor = 0;

      const worker = async () => {
        while (cursor < baseCues.length) {
          const idx = cursor;
          cursor += 1;
          const cue = baseCues[idx];
          const textToSpeak = cue.translatedText.trim();
          if (!textToSpeak) continue;

          const ttsResp = await withRetry(() =>
            ttsAi.models.generateContent({
              model: "gemini-3.8-flash-lite-tts",
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text: textToSpeak,
                      ...(dubbingStyle
                        ? {
                            speechMetadata: {
                              style: dubbingStyle,
                            },
                          }
                        : {}),
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {
                      voiceName: resolvedVoice,
                    },
                  },
                },
              },
            })
          );

          const wavBase64 = ttsResp.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (wavBase64) {
            baseCues[idx].dubAudioBase64 = wavBase64;
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, baseCues.length) }, () => worker())
      );

      res.json({ rawTranscript, cues: baseCues });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Chrome Extension Rolling Pre-Buffer Endpoint: Translate timed captions + 2-way parallel studio TTS
  app.post("/api/extension/dub-chunk", async (req, res) => {
    if (!getApiKey()) {
      return res.status(503).json({
        error: "Chưa cấu hình GEMINI_API_KEY trong Settings > Secrets.",
      });
    }

    const {
      cues,
      targetLanguage = "vi",
      voiceName = "Kore",
      dubbingStyle = "Tự nhiên, mạch lạc, giàu cảm xúc, phù hợp lồng tiếng video",
      glossary = "",
    } = req.body as {
      cues?: Array<{ startMs: number; endMs: number; text: string }>;
      targetLanguage?: string;
      voiceName?: string;
      dubbingStyle?: string;
      glossary?: string;
    };

    if (!Array.isArray(cues) || cues.length === 0) {
      return res.status(400).json({ error: "Danh sách câu cần lồng tiếng trống." });
    }

    try {
      const safeCues = cues
        .slice(0, 24)
        .map((c, idx) => ({
          idx,
          startMs: Math.max(0, Math.round(Number(c.startMs) || 0)),
          endMs: Math.max(
            Math.round(Number(c.startMs) || 0) + 600,
            Math.round(Number(c.endMs) || 0)
          ),
          durationSec: Number(
            (
              Math.max(600, (Number(c.endMs) || 0) - (Number(c.startMs) || 0)) / 1000
            ).toFixed(2)
          ),
          text: String(c.text || "").trim(),
        }))
        .filter((c) => c.text.length > 0);

      if (safeCues.length === 0) {
        return res.json({ cues: [] });
      }

      // 1. Natural dubbing translation with Gemini 4 Hydrogen (LOW thinking for snappy 3-5s turnaround)
      const translatePrompt = [
        `You are a professional dubbing translator for YouTube, movies, and online courses.`,
        `Translate each cue naturally into target language code "${targetLanguage}" so the spoken dubbing fits comfortably inside its durationSec.`,
        `Voice tone & style: ${dubbingStyle}.`,
        glossary ? `Keep these glossary terms accurate/consistent: ${glossary}.` : "",
        `Input JSON:\n${JSON.stringify(
          safeCues.map((c) => ({ idx: c.idx, durationSec: c.durationSec, text: c.text }))
        )}`,
      ]
        .filter(Boolean)
        .join("\n");

      const trResp = await withRetry(() =>
        ai.models.generateContent({
          model: "gemini-4-hydrogen",
          contents: translatePrompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  idx: { type: Type.INTEGER },
                  translatedText: { type: Type.STRING },
                },
                required: ["idx", "translatedText"],
              },
            },
          },
        })
      );

      const translatedArr = JSON.parse((trResp.text ?? "[]").trim()) as Array<{
        idx: number;
        translatedText: string;
      }>;
      const trMap = new Map(
        translatedArr.map((item) => [item.idx, String(item.translatedText || "").trim()])
      );

      const results = safeCues.map((c) => ({
        startMs: c.startMs,
        endMs: c.endMs,
        sourceText: c.text,
        translatedText: trMap.get(c.idx) || c.text,
        dubAudioBase64: undefined as string | undefined,
      }));

      // 2. Synthesize natural studio voice with 2-way concurrency via gemini-3.8-flash-lite-tts
      const resolvedVoice = voiceName === "mirror" ? "Kore" : voiceName;
      const concurrency = 2;
      let cursor = 0;

      const worker = async () => {
        while (cursor < results.length) {
          const idx = cursor;
          cursor += 1;
          const textToSpeak = results[idx].translatedText.trim();
          if (!textToSpeak) continue;

          const ttsResp = await withRetry(() =>
            ttsAi.models.generateContent({
              model: "gemini-3.8-flash-lite-tts",
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text: textToSpeak,
                      ...(dubbingStyle
                        ? {
                            speechMetadata: {
                              style: dubbingStyle,
                            },
                          }
                        : {}),
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {
                      voiceName: resolvedVoice,
                    },
                  },
                },
              },
            })
          );

          const wavBase64 = ttsResp.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (wavBase64) {
            results[idx].dubAudioBase64 = wavBase64;
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, results.length) }, () => worker())
      );

      res.json({ cues: results });
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // One-click pre-configured Chrome Extension ZIP download
  app.get("/api/extension/download", (req, res) => {
    try {
      const extDir = path.resolve(__dirname, "extension");
      const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https")
        .split(",")[0]
        .trim();
      const host = String(req.headers["x-forwarded-host"] || req.get("host") || `localhost:${PORT}`)
        .split(",")[0]
        .trim();
      const defaultOrigin = `${proto}://${host}`;

      const rawServerUrl = typeof req.query.serverUrl === "string" ? req.query.serverUrl.trim() : "";
      const serverUrl = (rawServerUrl || defaultOrigin).replace(/\/+$/, "");
      const targetLanguage =
        typeof req.query.targetLanguage === "string" && req.query.targetLanguage.trim()
          ? req.query.targetLanguage.trim()
          : "vi";
      const voiceName =
        typeof req.query.voiceName === "string" && req.query.voiceName.trim()
          ? req.query.voiceName.trim()
          : "Kore";
      const chunkDurationSec = Math.max(
        15,
        Math.min(20, Number(req.query.chunkDurationSec) || 18)
      );
      const subtitleMode =
        req.query.subtitleMode === "off" ||
        req.query.subtitleMode === "bilingual" ||
        req.query.subtitleMode === "translated"
          ? req.query.subtitleMode
          : "translated";
      const originalVolumeRatio = Math.max(
        0,
        Math.min(0.6, Number(req.query.originalVolumeRatio ?? 0.2))
      );

      const customConfig = {
        serverUrl,
        targetLanguage,
        voiceName,
        dubbingStyle: "Tự nhiên, mạch lạc, giàu cảm xúc, phù hợp lồng tiếng video",
        chunkDurationSec,
        originalVolumeRatio,
        dubVolume: 1.0,
        subtitleMode,
        glossary: "macOS, Lumina, AI",
      };

      const filesToInclude = [
        "manifest.json",
        "background.js",
        "content.js",
        "youtube-bridge.js",
        "offscreen.html",
        "offscreen.js",
        "popup.html",
        "popup.js",
      ];

      const entries: Array<{ name: string; data: Buffer | string }> = [];
      for (const fileName of filesToInclude) {
        const filePath = path.join(extDir, fileName);
        if (fs.existsSync(filePath)) {
          entries.push({
            name: `lumina-dub-extension/${fileName}`,
            data: fs.readFileSync(filePath),
          });
        }
      }

      entries.push({
        name: "lumina-dub-extension/config.json",
        data: JSON.stringify(customConfig, null, 2),
      });

      for (const size of [16, 48, 128]) {
        const iconPath = path.join(extDir, "icons", `icon${size}.png`);
        const iconBuf = fs.existsSync(iconPath)
          ? fs.readFileSync(iconPath)
          : generateLuminaIconPng(size);
        entries.push({
          name: `lumina-dub-extension/icons/icon${size}.png`,
          data: iconBuf,
        });
      }

      const zipBuf = buildZipArchive(entries);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="lumina-dub-extension.zip"'
      );
      res.setHeader("Content-Length", String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      const { status, message } = formatApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Mount Vite dev middleware or static dist assets
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    const reqUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    if (reqUrl.pathname === "/ws/live-translate") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // Real-time Speech-to-Speech Translation WebSocket Bridge (gemini-4-live-translate)
  wss.on("connection", (clientWs: WebSocket, request) => {
    if (!getApiKey()) {
      clientWs.send(
        JSON.stringify({
          type: "error",
          message: "Chưa cấu hình GEMINI_API_KEY trong Settings > Secrets.",
        })
      );
      clientWs.close();
      return;
    }

    const reqUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    const targetLanguageCode = reqUrl.searchParams.get("targetLanguageCode") || "vi";
    const voiceName = reqUrl.searchParams.get("voiceName") || "mirror";
    const echoTargetLanguage = reqUrl.searchParams.get("echoTargetLanguage") === "true";
    const glossary = (reqUrl.searchParams.get("glossary") || "").trim();

    let closed = false;

    const liveConfig: Record<string, unknown> = {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      translationConfig: {
        targetLanguageCode,
        echoTargetLanguage,
      },
    };

    if (voiceName && voiceName !== "mirror") {
      liveConfig.speechConfig = {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      };
    }

    if (glossary) {
      liveConfig.systemInstruction = `Glossary terms to translate accurately: ${glossary}`;
    }

    const sessionPromise = liveAi.live.connect({
      model: "gemini-4-live-translate",
      config: liveConfig,
      callbacks: {
        onopen: () => {
          if (!closed && clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(
              JSON.stringify({
                type: "ready",
                targetLanguageCode,
                voiceName,
              })
            );
          }
        },
        onmessage: (message: LiveServerMessage) => {
          if (closed || clientWs.readyState !== WebSocket.OPEN) return;
          const content = message.serverContent;
          if (!content) return;

          if (content.inputTranscription?.text) {
            clientWs.send(
              JSON.stringify({
                type: "inputTranscript",
                text: content.inputTranscription.text,
              })
            );
          }
          if (content.outputTranscription?.text) {
            clientWs.send(
              JSON.stringify({
                type: "outputTranscript",
                text: content.outputTranscription.text,
              })
            );
          }
          for (const part of content.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              // Send raw 24kHz 16-bit PCM binary frame directly to browser (zero JSON/base64 overhead)
              clientWs.send(Buffer.from(part.inlineData.data, "base64"));
            }
          }
          if (content.interrupted) {
            clientWs.send(JSON.stringify({ type: "interrupted" }));
          }
          if (content.turnComplete) {
            clientWs.send(JSON.stringify({ type: "turnComplete" }));
          }
        },
        onerror: (err: unknown) => {
          if (!closed && clientWs.readyState === WebSocket.OPEN) {
            const { message } = formatApiError(err);
            clientWs.send(JSON.stringify({ type: "error", message }));
          }
        },
        onclose: () => {
          if (!closed && clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: "closed" }));
          }
        },
      },
    });

    sessionPromise.catch((err) => {
      if (!closed && clientWs.readyState === WebSocket.OPEN) {
        const { message } = formatApiError(err);
        clientWs.send(JSON.stringify({ type: "error", message }));
        clientWs.close();
      }
    });

    clientWs.on("message", (raw, isBinary) => {
      try {
        let base64Audio: string | undefined;
        if (isBinary) {
          const buf = Buffer.isBuffer(raw)
            ? raw
            : Array.isArray(raw)
            ? Buffer.concat(raw)
            : Buffer.from(raw as ArrayBuffer);
          if (buf.byteLength > 0) {
            base64Audio = buf.toString("base64");
          }
        } else {
          const payload = JSON.parse(raw.toString()) as { audio?: string };
          base64Audio = payload.audio;
        }

        if (base64Audio) {
          sessionPromise
            .then((session) => {
              if (!closed) {
                session.sendRealtimeInput({
                  audio: {
                    data: base64Audio!,
                    mimeType: "audio/pcm;rate=16000",
                  },
                });
              }
            })
            .catch(() => {
              // Handled in sessionPromise.catch above
            });
        }
      } catch {
        // Ignore malformed frames
      }
    });

    clientWs.on("close", () => {
      closed = true;
      sessionPromise
        .then((session) => {
          session.close();
        })
        .catch(() => {
          // Ignore close errors
        });
    });
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Lumina Dub server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
