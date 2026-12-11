import { useMemo, useState } from "react";
import { Copy, FileText, FolderOpen, Plus, Search, Trash2 } from "lucide-react";
import type { DubbingProject } from "../types";
import { LANGUAGES, getLanguageLabel } from "../data/catalog";
import { formatShortTime } from "../utils/srt";
import { downloadSrtFile } from "../utils/exporter";

interface HistoryViewProps {
  projects: DubbingProject[];
  activeProjectId: string;
  onOpenProject: (id: string) => void;
  onDuplicateProject: (id: string) => void;
  onDeleteProject: (id: string) => void;
  onCreateNewProject: () => void;
  onNotify: (msg: string) => void;
}

function formatDateVi(iso: string): string {
  try {
    return new Intl.DateTimeFormat("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function HistoryView({
  projects,
  activeProjectId,
  onOpenProject,
  onDuplicateProject,
  onDeleteProject,
  onCreateNewProject,
  onNotify,
}: HistoryViewProps) {
  const [search, setSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<"all" | "video" | "realtime">("all");
  const [langFilter, setLangFilter] = useState("all");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (modeFilter !== "all" && p.mode !== modeFilter) return false;
      if (langFilter !== "all" && p.targetLanguage !== langFilter) return false;
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.sourcePlatform.toLowerCase().includes(q) ||
        p.cues.some(
          (c) =>
            c.translatedText.toLowerCase().includes(q) ||
            c.sourceText.toLowerCase().includes(q)
        )
      );
    });
  }, [projects, search, modeFilter, langFilter]);

  return (
    <div className="mx-auto flex h-full w-full max-w-[1320px] flex-col gap-5 p-4 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
            Lịch sử dịch & Dự án đã lưu
          </h1>
          <p className="mt-0.5 text-sm text-neutral-500 dark:text-neutral-400">
            {projects.length} dự án được lưu cục bộ trên macOS · Có thể mở lại để chỉnh sửa phụ đề hoặc xuất SRT bất kỳ lúc nào
          </p>
        </div>

        <button
          type="button"
          onClick={onCreateNewProject}
          className="inline-flex items-center gap-2 self-start rounded-lg bg-[#0071E3] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0062C4] whitespace-nowrap shrink-0 sm:self-auto"
        >
          <Plus className="h-3.5 w-3.5" />
          Tạo dự án mới
        </button>
      </div>

      {/* Filter toolbar */}
      <div className="flex flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between dark:border-neutral-800 dark:bg-[#1C1C1F]">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-neutral-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm theo tên dự án, nền tảng hoặc nội dung phụ đề..."
            aria-label="Tìm trong lịch sử dịch"
            className="w-full rounded-lg border border-neutral-200 bg-neutral-50 py-2 pr-3 pl-9 text-sm text-neutral-900 placeholder:text-neutral-400 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900">
            {[
              { id: "all", label: "Tất cả" },
              { id: "video", label: "Studio Video" },
              { id: "realtime", label: "Trực tiếp" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setModeFilter(tab.id as "all" | "video" | "realtime")}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  modeFilter === tab.id
                    ? "bg-white text-neutral-900 shadow-xs dark:bg-neutral-800 dark:text-white"
                    : "text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Lọc theo ngôn ngữ đích"
            value={langFilter}
            onChange={(e) => setLangFilter(e.target.value)}
            className="rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
          >
            <option value="all">Mọi ngôn ngữ đích</option>
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* History list */}
      <div className="overflow-hidden rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-[#1C1C1F]">
        {filtered.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
              Không tìm thấy dự án phù hợp
            </p>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Thử đổi bộ lọc tìm kiếm hoặc tạo dự án dịch thuật mới.
            </p>
            <button
              type="button"
              onClick={onCreateNewProject}
              className="mt-4 rounded-lg bg-[#0071E3] px-4 py-2 text-xs font-medium text-white hover:bg-[#0062C4]"
            >
              Tạo dự án mới
            </button>
          </div>
        ) : (
          <div className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {filtered.map((proj) => {
              const isCurrent = proj.id === activeProjectId;
              return (
                <div
                  key={proj.id}
                  className="flex flex-col gap-4 p-4 transition-colors hover:bg-neutral-50/70 sm:flex-row sm:items-center sm:justify-between dark:hover:bg-neutral-900/40"
                >
                  <div className="flex min-w-0 items-center gap-4">
                    <div className="relative h-16 w-28 shrink-0 overflow-hidden rounded-lg bg-neutral-900">
                      {proj.thumbnailUrl ? (
                        <img
                          src={proj.thumbnailUrl}
                          alt={proj.title}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-xs font-medium text-neutral-400">
                          {proj.mode === "realtime" ? "LIVE" : "VIDEO"}
                        </div>
                      )}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="truncate text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                          {proj.title}
                        </h2>
                        {isCurrent && (
                          <span className="text-xs font-medium text-[#0071E3] whitespace-nowrap">
                            · Đang mở
                          </span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                        <span>
                          {getLanguageLabel(proj.sourceLanguage)} →{" "}
                          {getLanguageLabel(proj.targetLanguage)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{proj.sourcePlatform}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {proj.cues.length} phụ đề
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatShortTime(proj.durationMs)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Cập nhật {formatDateVi(proj.updatedAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenProject(proj.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white whitespace-nowrap"
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      Mở Studio
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        downloadSrtFile(proj, "translated", "srt");
                        onNotify(`Đã xuất file SRT cho "${proj.title}".`);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      Xuất SRT
                    </button>
                    <button
                      type="button"
                      onClick={() => onDuplicateProject(proj.id)}
                      aria-label={`Nhân bản dự án ${proj.title}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteProject(proj.id)}
                      aria-label={`Xóa dự án ${proj.title}`}
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
