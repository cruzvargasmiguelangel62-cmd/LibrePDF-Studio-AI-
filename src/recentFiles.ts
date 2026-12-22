export interface RecentFile {
  path: string;
  name: string;
  openedAt: number;
  pages?: number;
}

const KEY = "librepdf_recent_v1";
const MAX_ITEMS = 12;

export function getRecentFiles(): RecentFile[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persist(list: RecentFile[]): RecentFile[] {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {}
  return list;
}

export function addRecentFile(entry: Omit<RecentFile, "openedAt">): RecentFile[] {
  const key = entry.path.toLowerCase();
  const rest = getRecentFiles().filter((f) => f.path.toLowerCase() !== key);
  return persist([{ ...entry, openedAt: Date.now() }, ...rest].slice(0, MAX_ITEMS));
}

export function removeRecentFile(path: string): RecentFile[] {
  const key = path.toLowerCase();
  return persist(getRecentFiles().filter((f) => f.path.toLowerCase() !== key));
}

export function clearRecentFiles(): RecentFile[] {
  return persist([]);
}

export function formatRelativeTime(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 1) return "hace un momento";
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `hace ${diffH} h`;
  const diffD = Math.floor(diffH / 24);
  if (diffD === 1) return "ayer";
  if (diffD < 30) return `hace ${diffD} días`;
  return new Date(ts).toLocaleDateString("es-MX");
}
