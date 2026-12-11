import "dotenv/config";
import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer, WebSocket } from "ws";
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
  app.use(express.json({ limit: "40mb" }));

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
              clientWs.send(
                JSON.stringify({
                  type: "audio",
                  audio: part.inlineData.data,
                })
              );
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

    clientWs.on("message", (raw) => {
      try {
        const payload = JSON.parse(raw.toString()) as { audio?: string };
        if (payload.audio) {
          sessionPromise
            .then((session) => {
              if (!closed) {
                session.sendRealtimeInput({
                  audio: {
                    data: payload.audio!,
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
