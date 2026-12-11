import type { DubbingProject } from "../types";
import { SEED_PROJECTS } from "../data/catalog";

const PROJECTS_KEY = "lumina_dub_projects_v1";
const THEME_KEY = "lumina_dub_theme_v1";

export function loadProjects(): DubbingProject[] {
  try {
    const raw = localStorage.getItem(PROJECTS_KEY);
    if (!raw) {
      saveProjects(SEED_PROJECTS);
      return SEED_PROJECTS;
    }
    const parsed = JSON.parse(raw) as DubbingProject[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      saveProjects(SEED_PROJECTS);
      return SEED_PROJECTS;
    }
    return parsed;
  } catch {
    return SEED_PROJECTS;
  }
}

export function saveProjects(projects: DubbingProject[]): void {
  try {
    // Strip transient in-memory dubAudioBase64 payloads before storing in localStorage
    const light = projects.map((proj) => ({
      ...proj,
      cues: proj.cues.map(({ dubAudioBase64: _ignored, ...rest }) => rest),
    }));
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(light));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function loadTheme(): "light" | "dark" {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "dark" || stored === "light") return stored;
  } catch {
    // ignore
  }
  return "light";
}

export function saveTheme(theme: "light" | "dark"): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}
