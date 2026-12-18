const unauthorizedListeners = new Set<() => void>();

export function getStudioAuthToken(): string {
  if (typeof document === "undefined") return "";
  const meta = document.querySelector('meta[name="oasis-studio-token"]');
  return meta?.getAttribute("content")?.trim() || "";
}

export function onStudioUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyStudioUnauthorized(): void {
  for (const listener of unauthorizedListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export function appendStudioTokenToUrl(rawUrl: string): string {
  const token = getStudioAuthToken();
  if (!token || !rawUrl) return rawUrl;
  if (/(?:^|[?&])token=/.test(rawUrl)) return rawUrl;
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}token=${encodeURIComponent(token)}`;
}

export async function studioFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getStudioAuthToken();
  if (token && !headers.has("X-Studio-Token")) {
    headers.set("X-Studio-Token", token);
  }
  const resp = await fetch(input, { ...init, headers });
  if (resp.status === 401) {
    notifyStudioUnauthorized();
  }
  return resp;
}
