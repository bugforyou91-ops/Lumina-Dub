import type { DubbingProject, LanguageOption, VoiceOption } from "../types";

export const LANGUAGES: LanguageOption[] = [
  { code: "vi", label: "Tiếng Việt", nativeLabel: "Vietnamese" },
  { code: "en", label: "Tiếng Anh", nativeLabel: "English" },
  { code: "ja", label: "Tiếng Nhật", nativeLabel: "日本語" },
  { code: "ko", label: "Tiếng Hàn", nativeLabel: "한국어" },
  { code: "zh", label: "Tiếng Trung", nativeLabel: "中文" },
  { code: "fr", label: "Tiếng Pháp", nativeLabel: "Français" },
  { code: "de", label: "Tiếng Đức", nativeLabel: "Deutsch" },
  { code: "es", label: "Tiếng Tây Ban Nha", nativeLabel: "Español" },
  { code: "th", label: "Tiếng Thái", nativeLabel: "ไทย" },
  { code: "id", label: "Tiếng Indonesia", nativeLabel: "Bahasa Indonesia" },
  { code: "it", label: "Tiếng Ý", nativeLabel: "Italiano" },
  { code: "pt", label: "Tiếng Bồ Đào Nha", nativeLabel: "Português" },
  { code: "ru", label: "Tiếng Nga", nativeLabel: "Русский" },
  { code: "hi", label: "Tiếng Hindi", nativeLabel: "हिन्दी" },
  { code: "ar", label: "Tiếng Ả Rập", nativeLabel: "العربية" },
];

export const SOURCE_LANGUAGES: LanguageOption[] = [
  { code: "auto", label: "Tự động nhận diện", nativeLabel: "Auto-detect" },
  ...LANGUAGES,
];

export const PRESET_VOICES: VoiceOption[] = [
  {
    id: "mirror",
    displayName: "Giữ âm sắc gốc",
    description: "Tự động mô phỏng chất giọng của người nói trong thời gian thực",
    gender: "Tự động",
    realtimeOnly: true,
  },
  {
    id: "Kore",
    displayName: "Kore",
    description: "Giọng nữ rõ ràng, tự nhiên, phù hợp thuyết trình & phim tài liệu",
    gender: "Nữ",
  },
  {
    id: "Zephyr",
    displayName: "Zephyr",
    description: "Giọng sáng, nhịp độ linh hoạt, phù hợp video công nghệ & YouTube",
    gender: "Nữ",
  },
  {
    id: "Puck",
    displayName: "Puck",
    description: "Giọng nam trẻ trung, gần gũi, phù hợp podcast & hội thoại",
    gender: "Nam",
  },
  {
    id: "Charon",
    displayName: "Charon",
    description: "Giọng nam trầm ấm, đĩnh đạc, phù hợp phóng sự & thuyết minh",
    gender: "Nam",
  },
  {
    id: "Fenrir",
    displayName: "Fenrir",
    description: "Giọng nam nội lực, dứt khoát, phù hợp keynote & sự kiện",
    gender: "Nam",
  },
];

export const DUBBING_STYLES: string[] = [
  "Tự nhiên, mạch lạc, phù hợp lồng tiếng video",
  "Chuyên nghiệp như phát thanh viên sự kiện",
  "Trầm ấm, giàu cảm xúc kiểu phim tài liệu",
  "Thân thiện, gần gũi kiểu podcast trò chuyện",
  "Ngắn gọn, dứt khoát theo nhịp khung hình",
];

export const SUPPORTED_PLATFORMS = [
  "macOS Desktop",
  "YouTube",
  "Zoom & Google Meet",
  "Netflix / Trình duyệt",
  "TikTok / Reels",
  "File cục bộ (MP4, MOV, WebM)",
];

export function getLanguageLabel(code: string): string {
  if (code === "auto") return "Tự động";
  return LANGUAGES.find((l) => l.code === code)?.label ?? code.toUpperCase();
}

export const SEED_PROJECTS: DubbingProject[] = [
  {
    id: "proj-keynote-2026",
    title: "Keynote Ra mắt Kiến trúc Âm thanh 2026",
    sourcePlatform: "YouTube · 16:9",
    sourceLanguage: "en",
    targetLanguage: "vi",
    voiceName: "Kore",
    dubbingStyle: "Chuyên nghiệp như phát thanh viên sự kiện",
    glossary: "Lumina, Spatial Audio, macOS",
    durationMs: 28000,
    thumbnailUrl: "/src/assets/images/demo_keynote_frame_1796960637857.jpg",
    mode: "video",
    createdAt: "2026-12-09T09:15:00.000Z",
    updatedAt: "2026-12-10T14:20:00.000Z",
    cues: [
      {
        id: "cue-k-1",
        startMs: 500,
        endMs: 5400,
        speaker: "Diễn giả chính",
        sourceText: "Good morning everyone, and welcome back to our annual hardware and audio showcase.",
        translatedText: "Chào buổi sáng mọi người, chào mừng quay trở lại buổi giới thiệu phần cứng và âm thanh thường niên.",
      },
      {
        id: "cue-k-2",
        startMs: 5800,
        endMs: 11200,
        speaker: "Diễn giả chính",
        sourceText: "Today, we are removing the language barrier from live video with near-zero latency.",
        translatedText: "Hôm nay, chúng tôi xóa bỏ rào cản ngôn ngữ trên video trực tiếp với độ trễ gần như bằng không.",
      },
      {
        id: "cue-k-3",
        startMs: 11600,
        endMs: 17500,
        speaker: "Diễn giả chính",
        sourceText: "Every inflection, pause, and breath is preserved so the dubbed track feels completely natural.",
        translatedText: "Từng ngữ điệu, khoảng nghỉ và nhịp thở đều được giữ trọn để bản lồng tiếng hoàn toàn tự nhiên.",
      },
      {
        id: "cue-k-4",
        startMs: 18000,
        endMs: 23500,
        speaker: "Diễn giả chính",
        sourceText: "Editors can fine-tune any subtitle timestamp directly on macOS and export clean SRT or MP4 files.",
        translatedText: "Biên tập viên có thể tinh chỉnh từng mốc phụ đề ngay trên macOS và xuất file SRT hoặc MP4 sắc nét.",
      },
      {
        id: "cue-k-5",
        startMs: 24000,
        endMs: 27600,
        speaker: "Diễn giả chính",
        sourceText: "Let us hear how it performs in real time across multiple platforms.",
        translatedText: "Hãy cùng lắng nghe khả năng xử lý thời gian thực trên nhiều nền tảng ngay sau đây.",
      },
    ],
  },
  {
    id: "proj-tokyo-craft",
    title: "Phỏng vấn Thiết kế Công nghiệp Tokyo",
    sourcePlatform: "File cục bộ · MOV",
    sourceLanguage: "ja",
    targetLanguage: "vi",
    voiceName: "Charon",
    dubbingStyle: "Trầm ấm, giàu cảm xúc kiểu phim tài liệu",
    glossary: "Wabi-sabi, Studio, Prototype",
    durationMs: 24000,
    thumbnailUrl: "/src/assets/images/demo_design_interview_1796960638766.jpg",
    mode: "video",
    createdAt: "2026-12-08T16:40:00.000Z",
    updatedAt: "2026-12-09T11:05:00.000Z",
    cues: [
      {
        id: "cue-t-1",
        startMs: 800,
        endMs: 6500,
        speaker: "Kenji Sato",
        sourceText: "良い道具は、使っている人の思考を邪魔しない静けさを持っています。",
        translatedText: "Một công cụ tốt luôn mang sự tĩnh lặng để không bao giờ làm gián đoạn dòng suy nghĩ của người dùng.",
      },
      {
        id: "cue-t-2",
        startMs: 7000,
        endMs: 14200,
        speaker: "Kenji Sato",
        sourceText: "私たちは試作のたびに、指先が触れる角の丸みと重さのバランスをミリ単位で調整します。",
        translatedText: "Sau mỗi mẫu thử nghiệm, chúng tôi căn chỉnh độ bo góc nơi đầu ngón tay và sự cân bằng trọng lượng đến từng milimet.",
      },
      {
        id: "cue-t-3",
        startMs: 14800,
        endMs: 22800,
        speaker: "Kenji Sato",
        sourceText: "余分な装飾を削ぎ落としたとき、初めて機能そのものの美しさが現れるのです。",
        translatedText: "Chỉ khi gọt bỏ mọi chi tiết thừa thãi, vẻ đẹp thuần khiết của chính công năng mới thực sự hiện hữu.",
      },
    ],
  },
  {
    id: "proj-live-podcast",
    title: "Phiên dịch trực tiếp Podcast Sản phẩm #14",
    sourcePlatform: "Zoom & Meet · Trực tiếp",
    sourceLanguage: "en",
    targetLanguage: "vi",
    voiceName: "Puck",
    dubbingStyle: "Thân thiện, gần gũi kiểu podcast trò chuyện",
    glossary: "Latency, PCM, Pipeline",
    durationMs: 20000,
    thumbnailUrl: "/src/assets/images/demo_podcast_studio_1796960637485.jpg",
    mode: "realtime",
    createdAt: "2026-12-07T08:30:00.000Z",
    updatedAt: "2026-12-08T19:12:00.000Z",
    cues: [
      {
        id: "cue-p-1",
        startMs: 400,
        endMs: 6200,
        speaker: "Host",
        sourceText: "Welcome to episode fourteen. Today we are talking about real-time voice localization.",
        translatedText: "Chào mừng đến với tập mười bốn. Hôm nay chúng ta bàn về bản địa hóa giọng nói theo thời gian thực.",
      },
      {
        id: "cue-p-2",
        startMs: 6700,
        endMs: 13100,
        speaker: "Khách mời",
        sourceText: "Streaming directly from 16 kilohertz input to 24 kilohertz output eliminates the awkward pause.",
        translatedText: "Truyền thẳng luồng đầu vào 16 kHz sang đầu ra 24 kHz giúp loại bỏ hoàn toàn khoảng trễ khó chịu.",
      },
      {
        id: "cue-p-3",
        startMs: 13600,
        endMs: 19400,
        speaker: "Host",
        sourceText: "And saving the transcript straight into SRT saves hours of post-production every single week.",
        translatedText: "Và việc lưu ngay bản dịch thành file SRT giúp tiết kiệm hàng giờ hậu kỳ mỗi tuần.",
      },
    ],
  },
];
