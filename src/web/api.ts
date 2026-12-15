export async function api<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(result.error?.message ?? result.message ?? result.error ?? response.statusText);
  }
  return result;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to reach the whiteboard server';
}

export function navigate(path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
