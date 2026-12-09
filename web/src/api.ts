import type { MeResponse } from '../../shared/api';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body?.error ?? `Error ${res.status}`);
  return body as T;
}

export const getMe = () => api<MeResponse>('/api/me');
export const login = (password: string) =>
  api<{ ok: true }>('/api/login', { method: 'POST', body: JSON.stringify({ password }) });
export const logout = () => api<{ ok: true }>('/api/logout', { method: 'POST' });
