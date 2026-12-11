import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Command,
  Download,
  FileText,
  Film,
  History,
  Keyboard,
  Menu,
  Moon,
  Puzzle,
  Radio,
  Sun,
  X,
} from "lucide-react";
import type {
  AppView,
  DubbingProject,
  LiveAudioSource,
  SubtitleCue,
  VoiceOption,
} from "./types";
import { PRESET_VOICES, SEED_PROJECTS } from "./data/catalog";
import { loadProjects, loadTheme, saveProjects, saveTheme } from "./utils/storage";
import { downloadSrtFile } from "./utils/exporter";
import { useLiveTranslate } from "./hooks/useLiveTranslate";
import { StudioView } from "./components/StudioView";
import { LiveTranslateView } from "./components/LiveTranslateView";
import { HistoryView } from "./components/HistoryView";
import { ExtensionView } from "./components/ExtensionView";
import { ExportModal } from "./components/ExportModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { CommandPalette, type CommandItem } from "./components/CommandPalette";

export default function App() {
  const [projects, setProjects] = useState<DubbingProject[]>(() => loadProjects());
  const [activeProjectId, setActiveProjectId] = useState<string>(() => {
    const loaded = loadProjects();
    return loaded[0]?.id ?? SEED_PROJECTS[0].id;
  });
  const [activeView, setActiveView] = useState<AppView>(() => {
    const viewParam = new URLSearchParams(window.location.search).get("view");
    if (
      viewParam === "live" ||
      viewParam === "history" ||
      viewParam === "studio" ||
      viewParam === "extension"
    ) {
      return viewParam;
    }
    return "studio";
  });
  const [theme, setTheme] = useState<"light" | "dark">(() => loadTheme());
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Uploaded media state for current studio session
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Playback state for Studio
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(500);
  const [originalVolume, setOriginalVolume] = useState(0.3);
  const [dubVolume, setDubVolume] = useState(1);

  // Undo / Redo stacks for subtitle editing
  const [undoStack, setUndoStack] = useState<SubtitleCue[][]>([]);
  const [redoStack, setRedoStack] = useState<SubtitleCue[][]>([]);

  // Live translation configuration
  const [liveAudioSource, setLiveAudioSource] = useState<LiveAudioSource>(() => {
    const srcParam = new URLSearchParams(window.location.search).get("source");
    if (srcParam === "system" || srcParam === "mic" || srcParam === "studio") {
      return srcParam;
    }
    return "mic";
  });
  const [liveTargetLanguage, setLiveTargetLanguage] = useState("vi");
  const [liveVoiceName, setLiveVoiceName] = useState("mirror");
  const [liveEchoTarget, setLiveEchoTarget] = useState(false);
  const [liveAdaptiveCatchUp, setLiveAdaptiveCatchUp] = useState(true);
  const [liveGlossary, setLiveGlossary] = useState("macOS, Lumina, SRT");
  const [liveOutputVolume, setLiveOutputVolume] = useState(1);

  // Dynamic preset voices enriched from Gemini API
  const [voices, setVoices] = useState<VoiceOption[]>(PRESET_VOICES);

  // Modals & notifications
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const live = useLiveTranslate(videoRef);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0] ?? SEED_PROJECTS[0],
    [projects, activeProjectId]
  );

  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 3400);
  }, []);

  // Sync light/dark theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    saveTheme(theme);
  }, [theme]);

  // Persist projects whenever updated
  useEffect(() => {
    saveProjects(projects);
  }, [projects]);

  // Load dynamic preset voices from /api/voices (non-blocking)
  useEffect(() => {
    let active = true;
    fetch("/api/voices")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data?.voices || !Array.isArray(data.voices)) return;
        const knownIds = new Set(PRESET_VOICES.map((v) => v.id));
        const extra: VoiceOption[] = data.voices
          .filter((v: { id: string }) => v.id && !knownIds.has(v.id))
          .slice(0, 12)
          .map((v: { id: string; displayName?: string; description?: string; gender?: string }) => ({
            id: v.id,
            displayName: v.displayName || v.id,
            description: v.description || "",
            gender: v.gender === "female" ? "Nữ" : v.gender === "male" ? "Nam" : "",
          }));
        if (extra.length > 0) {
          setVoices([...PRESET_VOICES, ...extra]);
        }
      })
      .catch(() => {
        // Keep built-in preset voices
      });
    return () => {
      active = false;
    };
  }, []);

  // Virtual playback timer when demo project is played (or sync with <video> when uploaded)
  useEffect(() => {
    if (!isPlaying) return;

    if (videoUrl && videoRef.current) {
      const el = videoRef.current;
      el.play().catch(() => {});
      const onTime = () => setCurrentTimeMs(Math.round(el.currentTime * 1000));
      const onEnded = () => setIsPlaying(false);
      el.addEventListener("timeupdate", onTime);
      el.addEventListener("ended", onEnded);
      return () => {
        el.removeEventListener("timeupdate", onTime);
        el.removeEventListener("ended", onEnded);
      };
    }

    // Demo project virtual playback loop
    let lastTick = performance.now();
    let rafId = 0;
    const step = (now: number) => {
      const delta = now - lastTick;
      lastTick = now;
      setCurrentTimeMs((prev) => {
        const next = prev + delta;
        if (next >= activeProject.durationMs) {
          setIsPlaying(false);
          return 0;
        }
        return next;
      });
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, videoUrl, activeProject.durationMs]);

  const handleSeekMs = useCallback(
    (ms: number) => {
      const clamped = Math.max(0, Math.min(activeProject.durationMs, ms));
      setCurrentTimeMs(clamped);
      if (videoUrl && videoRef.current) {
        videoRef.current.currentTime = clamped / 1000;
      }
    },
    [activeProject.durationMs, videoUrl]
  );

  const handleTogglePlay = useCallback(() => {
    if (videoUrl && videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
        setIsPlaying(false);
      } else {
        setIsPlaying(true);
      }
    } else {
      setIsPlaying((prev) => !prev);
    }
  }, [isPlaying, videoUrl]);

  const handleUpdateProject = useCallback(
    (updated: DubbingProject, recordUndo = false) => {
      if (recordUndo) {
        setUndoStack((prev) => [...prev.slice(-24), activeProject.cues]);
        setRedoStack([]);
      }
      setProjects((prev) =>
        prev.map((p) => (p.id === updated.id ? updated : p))
      );
    },
    [activeProject.cues]
  );

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const previousCues = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev, activeProject.cues]);
    setProjects((prev) =>
      prev.map((p) =>
        p.id === activeProject.id
          ? { ...p, cues: previousCues, updatedAt: new Date().toISOString() }
          : p
      )
    );
  }, [undoStack, activeProject]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const nextCues = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev, activeProject.cues]);
    setProjects((prev) =>
      prev.map((p) =>
        p.id === activeProject.id
          ? { ...p, cues: nextCues, updatedAt: new Date().toISOString() }
          : p
      )
    );
  }, [redoStack, activeProject]);

  const handleSaveProject = useCallback(() => {
    const updated = { ...activeProject, updatedAt: new Date().toISOString() };
    setProjects((prev) => {
      const exists = prev.some((p) => p.id === updated.id);
      const next = exists
        ? prev.map((p) => (p.id === updated.id ? updated : p))
        : [updated, ...prev];
      saveProjects(next);
      return next;
    });
    notify(`Đã lưu "${activeProject.title}" vào Lịch sử dịch.`);
  }, [activeProject, notify]);

  const handleUploadMedia = useCallback(
    (file: File) => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      const nextUrl = URL.createObjectURL(file);
      setVideoFile(file);
      setVideoUrl(nextUrl);
      setIsPlaying(false);
      setCurrentTimeMs(0);

      // Probe media duration once metadata loads
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.src = nextUrl;
      probe.onloadedmetadata = () => {
        const durMs = Math.max(5000, Math.round((probe.duration || 30) * 1000));
        const cleanName = file.name.replace(/\.[^/.]+$/, "");
        setProjects((prev) =>
          prev.map((p) =>
            p.id === activeProject.id
              ? {
                  ...p,
                  title: cleanName,
                  sourcePlatform: `File cục bộ · ${file.name.split(".").pop()?.toUpperCase() || "MEDIA"}`,
                  durationMs: durMs,
                  updatedAt: new Date().toISOString(),
                }
              : p
          )
        );
      };

      notify(`Đã tải "${file.name}". Nhấn "Nhận diện & Dịch từ Video" để tạo phụ đề AI.`);
    },
    [activeProject.id, notify, videoUrl]
  );

  const handleToggleLive = useCallback(() => {
    if (live.status === "live" || live.status === "connecting") {
      live.stop();
      notify("Đã dừng phiên dịch trực tiếp.");
    } else {
      live.start({
        targetLanguageCode: liveTargetLanguage,
        voiceName: liveVoiceName,
        echoTargetLanguage: liveEchoTarget,
        glossary: liveGlossary,
        audioSource: liveAudioSource,
        outputVolume: liveOutputVolume,
        adaptiveCatchUp: liveAdaptiveCatchUp,
      });
    }
  }, [
    live,
    liveAdaptiveCatchUp,
    liveAudioSource,
    liveEchoTarget,
    liveGlossary,
    liveOutputVolume,
    liveTargetLanguage,
    liveVoiceName,
    notify,
  ]);

  const handleSaveLiveToStudio = useCallback(
    (cues: SubtitleCue[], durationMs: number) => {
      const nowIso = new Date().toISOString();
      const newProj: DubbingProject = {
        id: `proj-live-${Date.now()}`,
        title: `Phiên dịch trực tiếp ${new Date().toLocaleTimeString("vi-VN", {
          hour: "2-digit",
          minute: "2-digit",
        })}`,
        sourcePlatform:
          liveAudioSource === "system"
            ? "Đa nền tảng · Trực tiếp"
            : liveAudioSource === "studio"
            ? "Studio Video · Trực tiếp"
            : "Micro macOS · Trực tiếp",
        sourceLanguage: "auto",
        targetLanguage: liveTargetLanguage,
        voiceName: liveVoiceName === "mirror" ? "Kore" : liveVoiceName,
        dubbingStyle: "Tự nhiên, mạch lạc, phù hợp lồng tiếng video",
        glossary: liveGlossary,
        durationMs: Math.max(durationMs, 8000),
        thumbnailUrl: SEED_PROJECTS[2].thumbnailUrl,
        mode: "realtime",
        createdAt: nowIso,
        updatedAt: nowIso,
        cues,
      };
      setProjects((prev) => [newProj, ...prev]);
      setActiveProjectId(newProj.id);
      setActiveView("studio");
      setCurrentTimeMs(0);
      setIsPlaying(false);
      notify(`Đã lưu ${cues.length} đoạn thoại vào Studio & Lịch sử dịch.`);
    },
    [liveAudioSource, liveGlossary, liveTargetLanguage, liveVoiceName, notify]
  );

  const handleCreateNewProject = useCallback(() => {
    const nowIso = new Date().toISOString();
    const newProj: DubbingProject = {
      id: `proj-${Date.now()}`,
      title: `Dự án dịch mới ${projects.length + 1}`,
      sourcePlatform: "macOS Studio",
      sourceLanguage: "en",
      targetLanguage: "vi",
      voiceName: "Kore",
      dubbingStyle: "Tự nhiên, mạch lạc, phù hợp lồng tiếng video",
      glossary: "",
      durationMs: 20000,
      thumbnailUrl: SEED_PROJECTS[0].thumbnailUrl,
      mode: "video",
      createdAt: nowIso,
      updatedAt: nowIso,
      cues: [
        {
          id: `cue-init-${Date.now()}`,
          startMs: 500,
          endMs: 4500,
          speaker: "Người nói 1",
          sourceText: "Upload a video or edit this line to begin dubbing.",
          translatedText: "Tải lên tệp video hoặc chỉnh sửa dòng này để bắt đầu lồng tiếng.",
        },
      ],
    };
    setProjects((prev) => [newProj, ...prev]);
    setActiveProjectId(newProj.id);
    setActiveView("studio");
    setVideoFile(null);
    if (videoUrl) {
      URL.revokeObjectURL(videoUrl);
      setVideoUrl(null);
    }
    setCurrentTimeMs(0);
    setIsPlaying(false);
    notify("Đã tạo dự án mới.");
  }, [notify, projects.length, videoUrl]);

  const handleOpenProject = useCallback(
    (id: string) => {
      const target = projects.find((p) => p.id === id);
      setActiveProjectId(id);
      setActiveView("studio");
      setCurrentTimeMs(target?.cues[0]?.startMs ?? 0);
      setIsPlaying(false);
      setUndoStack([]);
      setRedoStack([]);
      setSidebarOpen(false);
    },
    [projects]
  );

  const handleDuplicateProject = useCallback(
    (id: string) => {
      const target = projects.find((p) => p.id === id);
      if (!target) return;
      const nowIso = new Date().toISOString();
      const copy: DubbingProject = {
        ...target,
        id: `proj-copy-${Date.now()}`,
        title: `${target.title} (Bản sao)`,
        createdAt: nowIso,
        updatedAt: nowIso,
        cues: target.cues.map((c, idx) => ({ ...c, id: `cue-copy-${Date.now()}-${idx}` })),
      };
      setProjects((prev) => [copy, ...prev]);
      notify(`Đã nhân bản "${target.title}".`);
    },
    [notify, projects]
  );

  const handleDeleteProject = useCallback(
    (id: string) => {
      setProjects((prev) => {
        const next = prev.filter((p) => p.id !== id);
        if (next.length === 0) return SEED_PROJECTS;
        if (activeProjectId === id) {
          setActiveProjectId(next[0].id);
        }
        return next;
      });
      notify("Đã xóa dự án khỏi lịch sử.");
    },
    [activeProjectId, notify]
  );

  // Global macOS keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      const mod = e.metaKey || e.ctrlKey;

      if (e.key === "Escape") {
        setPaletteOpen(false);
        setShortcutsOpen(false);
        setExportModalOpen(false);
        setSidebarOpen(false);
        return;
      }

      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }

      if (mod && e.key === "1") {
        e.preventDefault();
        setActiveView("studio");
        return;
      }
      if (mod && e.key === "2") {
        e.preventDefault();
        setActiveView("live");
        return;
      }
      if (mod && e.key === "3") {
        e.preventDefault();
        setActiveView("history");
        return;
      }
      if (mod && e.key === "4") {
        e.preventDefault();
        setActiveView("extension");
        return;
      }

      if (mod && e.key.toLowerCase() === "l") {
        e.preventDefault();
        setActiveView("live");
        handleToggleLive();
        return;
      }

      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSaveProject();
        return;
      }

      if (mod && e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        setExportModalOpen(true);
        return;
      }

      if (mod && !e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        downloadSrtFile(activeProject, "translated", "srt");
        notify(`Đã xuất nhanh tệp SRT cho "${activeProject.title}".`);
        return;
      }

      if (isTyping) return;

      if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if (activeView === "studio") {
        if (e.code === "Space") {
          e.preventDefault();
          handleTogglePlay();
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          handleSeekMs(currentTimeMs - 5000);
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          handleSeekMs(currentTimeMs + 5000);
          return;
        }
        if (mod && e.shiftKey && e.key.toLowerCase() === "z") {
          e.preventDefault();
          handleRedo();
          return;
        }
        if (mod && !e.shiftKey && e.key.toLowerCase() === "z") {
          e.preventDefault();
          handleUndo();
          return;
        }
        if (mod && e.key.toLowerCase() === "n") {
          e.preventDefault();
          const startMs = Math.max(0, Math.round(currentTimeMs));
          const newCue: SubtitleCue = {
            id: `cue-${Date.now()}`,
            startMs,
            endMs: startMs + 3500,
            speaker: "Người nói 1",
            sourceText: "",
            translatedText: "Nhập phụ đề mới...",
          };
          handleUpdateProject(
            {
              ...activeProject,
              cues: [...activeProject.cues, newCue].sort((a, b) => a.startMs - b.startMs),
              updatedAt: new Date().toISOString(),
            },
            true
          );
          notify("Đã thêm dòng phụ đề tại vị trí hiện tại.");
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeProject,
    activeView,
    currentTimeMs,
    handleRedo,
    handleSaveProject,
    handleSeekMs,
    handleToggleLive,
    handleTogglePlay,
    handleUndo,
    handleUpdateProject,
    notify,
  ]);

  const commands: CommandItem[] = useMemo(
    () => [
      {
        id: "cmd-studio",
        label: "Mở Studio Video & Phụ đề",
        category: "Điều hướng",
        shortcut: "⌘1",
        action: () => setActiveView("studio"),
      },
      {
        id: "cmd-live",
        label: "Mở Dịch & Lồng tiếng Trực tiếp",
        category: "Điều hướng",
        shortcut: "⌘2",
        action: () => setActiveView("live"),
      },
      {
        id: "cmd-history",
        label: "Mở Lịch sử dịch",
        category: "Điều hướng",
        shortcut: "⌘3",
        action: () => setActiveView("history"),
      },
      {
        id: "cmd-extension",
        label: "Tải & Cài đặt Extension Chrome (Lumina Dub Sync)",
        category: "Điều hướng",
        shortcut: "⌘4",
        action: () => setActiveView("extension"),
      },
      {
        id: "cmd-toggle-live",
        label: live.status === "live" ? "Dừng phiên dịch trực tiếp" : "Bắt đầu dịch trực tiếp ngay",
        category: "Trực tiếp",
        shortcut: "⌘L",
        action: () => {
          setActiveView("live");
          handleToggleLive();
        },
      },
      {
        id: "cmd-save",
        label: "Lưu dự án vào Lịch sử dịch",
        category: "Dự án",
        shortcut: "⌘S",
        action: handleSaveProject,
      },
      {
        id: "cmd-export-srt",
        label: "Xuất nhanh tệp phụ đề .SRT riêng biệt",
        category: "Xuất tệp",
        shortcut: "⌘E",
        action: () => {
          downloadSrtFile(activeProject, "translated", "srt");
          notify(`Đã xuất tệp .SRT cho "${activeProject.title}".`);
        },
      },
      {
        id: "cmd-export-video",
        label: "Xuất Video đa định dạng (MP4, MOV, WebM, WAV)",
        category: "Xuất tệp",
        shortcut: "⇧⌘E",
        action: () => setExportModalOpen(true),
      },
      {
        id: "cmd-new-project",
        label: "Tạo dự án dịch mới",
        category: "Dự án",
        action: handleCreateNewProject,
      },
      {
        id: "cmd-theme",
        label: theme === "dark" ? "Chuyển sang giao diện Sáng" : "Chuyển sang giao diện Tối macOS",
        category: "Giao diện",
        action: () => setTheme((prev) => (prev === "dark" ? "light" : "dark")),
      },
      {
        id: "cmd-shortcuts",
        label: "Xem danh sách phím tắt macOS",
        category: "Trợ giúp",
        shortcut: "?",
        action: () => setShortcutsOpen(true),
      },
    ],
    [
      activeProject,
      handleCreateNewProject,
      handleSaveProject,
      handleToggleLive,
      live.status,
      notify,
      theme,
    ]
  );

  const navItems: Array<{
    id: AppView;
    label: string;
    shortcut: string;
    icon: typeof Film;
  }> = [
    { id: "studio", label: "Studio Video", shortcut: "⌘1", icon: Film },
    { id: "live", label: "Dịch trực tiếp", shortcut: "⌘2", icon: Radio },
    { id: "history", label: "Lịch sử dịch", shortcut: "⌘3", icon: History },
    { id: "extension", label: "Extension", shortcut: "⌘4", icon: Puzzle },
  ];

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div>
        {/* Brand lockup */}
        <div className="flex h-14 items-center justify-between border-b border-neutral-200 px-4 dark:border-neutral-800">
          <span className="text-[15px] font-bold tracking-tight text-neutral-900 whitespace-nowrap dark:text-white">
            Lumina Dub
          </span>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Mở bảng lệnh nhanh"
            title="Bảng lệnh nhanh (⌘K)"
            className="inline-flex items-center gap-1 rounded-md border border-neutral-200 px-2 py-1 font-mono text-[11px] text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:border-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            <Command className="h-3 w-3" />K
          </button>
        </div>

        {/* Primary workspace navigation */}
        <nav aria-label="Điều hướng chính" className="space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveView(item.id);
                  setSidebarOpen(false);
                }}
                aria-current={active ? "page" : undefined}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? "bg-[#0071E3]/10 text-[#0071E3] dark:bg-[#0071E3]/20 dark:text-[#4CA6FF]"
                    : "text-neutral-600 hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800/70 dark:hover:text-neutral-100"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                  {item.id === "live" && live.status === "live" && (
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full bg-emerald-500"
                    />
                  )}
                </span>
                <span className="font-mono text-[11px] opacity-55">{item.shortcut}</span>
              </button>
            );
          })}
        </nav>

        {/* Recent projects list */}
        <div className="mt-2 border-t border-neutral-200 px-3 pt-4 dark:border-neutral-800">
          <div className="mb-2 px-3 text-xs font-medium text-neutral-400 dark:text-neutral-500">
            Dự án gần đây
          </div>
          <div className="space-y-0.5">
            {projects.slice(0, 5).map((proj) => {
              const selected = proj.id === activeProject.id && activeView === "studio";
              return (
                <button
                  key={proj.id}
                  type="button"
                  onClick={() => handleOpenProject(proj.id)}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs transition-colors ${
                    selected
                      ? "bg-neutral-200/80 font-medium text-neutral-900 dark:bg-neutral-800 dark:text-white"
                      : "text-neutral-600 hover:bg-neutral-200/50 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800/50 dark:hover:text-neutral-200"
                  }`}
                >
                  <span className="truncate pr-2">{proj.title}</span>
                  <span className="font-mono text-[10px] text-neutral-400 tabular-nums shrink-0">
                    {proj.cues.length}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Bottom macOS utilities */}
      <div className="border-t border-neutral-200 p-3 dark:border-neutral-800">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            className="inline-flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100 whitespace-nowrap"
          >
            <Keyboard className="h-3.5 w-3.5" />
            Phím tắt (?)
          </button>

          <button
            type="button"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            aria-label={theme === "dark" ? "Chuyển giao diện sáng" : "Chuyển giao diện tối"}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-600 transition-colors hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-[#F5F5F7] text-[#1D1D1F] dark:bg-[#141416] dark:text-[#F5F5F7]">
      {/* Desktop Left Sidebar (240px macOS style) */}
      <aside className="hidden w-[244px] shrink-0 border-r border-neutral-200 bg-[#EFEFF2]/80 lg:block dark:border-neutral-800 dark:bg-[#18181B]">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Sidebar */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu điều hướng"
        >
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setSidebarOpen(false)}
          />
          <aside className="relative z-10 flex w-[260px] flex-col border-r border-neutral-200 bg-[#F5F5F7] dark:border-neutral-800 dark:bg-[#18181B]">
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              aria-label="Đóng menu"
              className="absolute top-3 right-3 flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-800"
            >
              <X className="h-4 w-4" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar Contract (single row: left breadcrumb/title, right 1-2 crisp actions) */}
        <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-neutral-200 bg-white/90 px-4 backdrop-blur-sm sm:px-6 dark:border-neutral-800 dark:bg-[#1C1C1F]/90">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Mở menu điều hướng"
              className="flex h-9 w-9 items-center justify-center rounded-lg text-neutral-600 hover:bg-neutral-100 lg:hidden dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              <Menu className="h-5 w-5" />
            </button>

            {activeView === "studio" ? (
              <div className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                <span className="hidden text-neutral-400 sm:inline whitespace-nowrap">
                  Studio Video
                </span>
                <span className="hidden text-neutral-300 sm:inline dark:text-neutral-700">/</span>
                <input
                  type="text"
                  aria-label="Tên dự án"
                  value={activeProject.title}
                  onChange={(e) =>
                    handleUpdateProject(
                      { ...activeProject, title: e.target.value },
                      false
                    )
                  }
                  className="min-w-0 w-full max-w-[200px] truncate rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm font-semibold text-neutral-900 hover:border-neutral-200 focus:border-[#0071E3] focus:bg-white focus:outline-none sm:w-[320px] sm:max-w-none lg:w-[420px] dark:text-neutral-100 dark:hover:border-neutral-700 dark:focus:bg-neutral-900"
                />
              </div>
            ) : (
              <div className="truncate text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                {activeView === "live"
                  ? "Dịch & Lồng tiếng Thời gian thực"
                  : activeView === "extension"
                  ? "Extension Trình duyệt (Lumina Dub Sync)"
                  : "Lịch sử dịch"}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                downloadSrtFile(activeProject, "translated", "srt");
                notify(`Đã xuất tệp phụ đề .SRT cho "${activeProject.title}".`);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap shrink-0"
            >
              <FileText className="h-3.5 w-3.5" />
              Xuất SRT
            </button>

            <button
              type="button"
              onClick={() => setExportModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0062C4] whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Xuất Video
            </button>
          </div>
        </header>

        {/* Active Workspace Viewport */}
        <main className="flex-1 overflow-y-auto">
          {activeView === "studio" && (
            <StudioView
              project={activeProject}
              videoUrl={videoUrl}
              videoFile={videoFile}
              videoRef={videoRef}
              voices={voices}
              originalVolume={originalVolume}
              dubVolume={dubVolume}
              onOriginalVolumeChange={setOriginalVolume}
              onDubVolumeChange={setDubVolume}
              onUpdateProject={handleUpdateProject}
              onSaveProject={handleSaveProject}
              onUploadMedia={handleUploadMedia}
              onUndo={handleUndo}
              onRedo={handleRedo}
              canUndo={undoStack.length > 0}
              canRedo={redoStack.length > 0}
              isPlaying={isPlaying}
              onSetIsPlaying={setIsPlaying}
              onTogglePlay={handleTogglePlay}
              currentTimeMs={currentTimeMs}
              onSeekMs={handleSeekMs}
              onNotify={notify}
            />
          )}

          {activeView === "live" && (
            <LiveTranslateView
              status={live.status}
              errorMessage={live.errorMessage}
              displayCaptureBlocked={live.displayCaptureBlocked}
              turns={live.turns}
              inputLevel={live.inputLevel}
              outputLevel={live.outputLevel}
              elapsedMs={live.elapsedMs}
              queueLagSec={live.queueLagSec}
              reconnecting={live.reconnecting}
              audioSource={liveAudioSource}
              onAudioSourceChange={(src) => {
                setLiveAudioSource(src);
                live.clearError();
              }}
              targetLanguage={liveTargetLanguage}
              onTargetLanguageChange={setLiveTargetLanguage}
              voiceName={liveVoiceName}
              onVoiceNameChange={setLiveVoiceName}
              echoTargetLanguage={liveEchoTarget}
              onEchoTargetLanguageChange={setLiveEchoTarget}
              adaptiveCatchUp={liveAdaptiveCatchUp}
              onAdaptiveCatchUpChange={(enabled) => {
                setLiveAdaptiveCatchUp(enabled);
                live.setAdaptiveCatchUp(enabled);
              }}
              glossary={liveGlossary}
              onGlossaryChange={setLiveGlossary}
              outputVolume={liveOutputVolume}
              onOutputVolumeChange={(vol) => {
                setLiveOutputVolume(vol);
                live.setOutputVolume(vol);
              }}
              voices={voices}
              hasStudioVideo={Boolean(videoUrl)}
              onToggleLive={handleToggleLive}
              onCatchUpNow={() => {
                live.catchUpNow();
                notify("Đã xả hàng đợi cũ để bắt kịp lời thoại hiện tại.");
              }}
              onClearTurns={live.clearTurns}
              onSaveSessionToStudio={handleSaveLiveToStudio}
              onTestSpeaker={() => {
                live.testSpeaker();
                notify("Đang phát âm báo kiểm tra loa...");
              }}
              onNotify={notify}
            />
          )}

          {activeView === "history" && (
            <HistoryView
              projects={projects}
              activeProjectId={activeProject.id}
              onOpenProject={handleOpenProject}
              onDuplicateProject={handleDuplicateProject}
              onDeleteProject={handleDeleteProject}
              onCreateNewProject={handleCreateNewProject}
              onNotify={notify}
            />
          )}

          {activeView === "extension" && (
            <ExtensionView voices={voices} onNotify={notify} />
          )}
        </main>
      </div>

      {/* Modals */}
      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        project={activeProject}
        videoUrl={videoUrl}
        originalVolume={originalVolume}
        dubVolume={dubVolume}
        onNotify={notify}
      />

      <ShortcutsModal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <CommandPalette
        isOpen={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={commands}
      />

      {/* Quiet macOS Toast Notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-5 bottom-5 z-50 rounded-lg border border-neutral-200 bg-neutral-900 px-4 py-2.5 text-xs font-medium text-white shadow-lg dark:border-neutral-700 dark:bg-neutral-100 dark:text-neutral-900"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
