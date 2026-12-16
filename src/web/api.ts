function extractErrorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  if (record.error && typeof record.error === 'object') {
    const nested = (record.error as Record<string, unknown>).message;
    if (typeof nested === 'string') return nested;
  }
  if (typeof record.message === 'string') return record.message;
  if (typeof record.error === 'string') return record.error;
  return undefined;
}

export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: JSON.stringify(body),
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    throw new Error(extractErrorMessage(result) ?? response.statusText);
  }
  return result as T;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to reach the whiteboard server';
}

export function navigate(path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
