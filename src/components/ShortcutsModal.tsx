import { X } from "lucide-react";

interface ShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS = [
  {
    title: "Điều hướng & Ứng dụng macOS",
    items: [
      { keys: "⌘ K", desc: "Mở bảng lệnh nhanh (Command Palette)" },
      { keys: "⌘ 1", desc: "Chuyển sang Studio Video & Phụ đề" },
      { keys: "⌘ 2", desc: "Chuyển sang Dịch & Lồng tiếng Trực tiếp" },
      { keys: "⌘ 3", desc: "Mở Lịch sử dịch" },
      { keys: "⌘ 4", desc: "Mở cài đặt & tải Extension Chrome" },
      { keys: "?", desc: "Hiện / ẩn bảng phím tắt" },
    ],
  },
  {
    title: "Phát video & Biên tập phụ đề",
    items: [
      { keys: "Space", desc: "Phát / Tạm dừng video trong Studio" },
      { keys: "← / →", desc: "Tua lùi / tua tới 5 giây" },
      { keys: "⌘ N", desc: "Thêm dòng phụ đề mới tại vị trí hiện tại" },
      { keys: "⌘ Z", desc: "Hoàn tác chỉnh sửa phụ đề" },
      { keys: "⇧ ⌘ Z", desc: "Làm lại chỉnh sửa phụ đề" },
    ],
  },
  {
    title: "Trực tiếp, Lưu & Xuất tệp",
    items: [
      { keys: "⌘ L", desc: "Bắt đầu / Dừng phiên dịch trực tiếp" },
      { keys: "⌘ S", desc: "Lưu dự án hiện tại vào Lịch sử dịch" },
      { keys: "⌘ E", desc: "Xuất nhanh tệp phụ đề .SRT riêng biệt" },
      { keys: "⇧ ⌘ E", desc: "Mở hộp thoại Xuất Video đa định dạng" },
    ],
  },
];

export function ShortcutsModal({ isOpen, onClose }: ShortcutsModalProps) {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-800 dark:bg-[#1C1C1F]">
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
          <div>
            <h2
              id="shortcuts-modal-title"
              className="text-base font-semibold text-neutral-900 dark:text-neutral-100"
            >
              Phím tắt macOS
            </h2>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              Thao tác nhanh không cần rời bàn phím (Ctrl thay cho ⌘ trên Windows/Linux)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng bảng phím tắt"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto p-6">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title}>
              <h3 className="mb-2.5 text-xs font-semibold text-neutral-500 dark:text-neutral-400">
                {group.title}
              </h3>
              <div className="divide-y divide-neutral-100 border-t border-b border-neutral-100 dark:divide-neutral-800/80 dark:border-neutral-800/80">
                {group.items.map((item) => (
                  <div
                    key={item.keys}
                    className="flex items-center justify-between gap-4 py-2 text-sm"
                  >
                    <span className="text-neutral-700 dark:text-neutral-200">{item.desc}</span>
                    <kbd className="font-mono text-xs font-medium text-neutral-600 dark:text-neutral-300 whitespace-nowrap shrink-0 rounded border border-neutral-200 bg-neutral-50 px-2 py-0.5 dark:border-neutral-700 dark:bg-neutral-900">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
