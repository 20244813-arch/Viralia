import type { MeResponse } from '../../shared/api';
import type {
  AirtableCheckReport,
  AnalysisFilter,
  SyncReport,
  VideoDetail,
  VideoListResponse,
} from '../../shared/airtable';
import type {
  LibraryDetail,
  LibrarySummary,
  PatternFilterOptions,
  ReferenceFiltersInput,
  SelectionPreview,
} from '../../shared/patterns';
import type {
  CreateStyleGuideRequest,
  StyleGuideOptions,
  StyleGuideState,
  StyleGuideSummary,
} from '../../shared/styleGuide';

import type {
  AnalysisDetail,
  AnalysisSummary,
  BookSummary,
  CreateBookAnalysisRequest,
  NewAnalysisOptions,
  UploadBookRequest,
} from '../../shared/books';
import type { ChatRequest, HookWorkspace, MarkFinalRequest } from '../../shared/improve';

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

export const getAirtableStatus = () => api<AirtableCheckReport>('/api/airtable/status');
export const verifyAirtable = () => api<AirtableCheckReport>('/api/airtable/verify', { method: 'POST' });
export const syncAirtable = () => api<SyncReport>('/api/airtable/sync', { method: 'POST' });

export interface VideoFilters {
  fuente: 'todas' | 'propia' | 'externa' | 'ambas';
  plataforma: 'todas' | 'TIKTOK' | 'INSTAGRAM';
  estado: AnalysisFilter;
  minViews: string;
  maxViews: string;
  orden: 'views' | 'fecha' | 'likes' | 'saves';
  page: number;
}

export const getVideos = (f: VideoFilters) => {
  const q = new URLSearchParams({
    fuente: f.fuente,
    plataforma: f.plataforma,
    estado: f.estado,
    orden: f.orden,
    page: String(f.page),
  });
  if (f.minViews.trim()) q.set('minViews', f.minViews.trim());
  if (f.maxViews.trim()) q.set('maxViews', f.maxViews.trim());
  return api<VideoListResponse>(`/api/videos?${q}`);
};

export const getVideoDetail = (id: string) => api<VideoDetail>(`/api/videos/${encodeURIComponent(id)}`);
export const analyzePending = () => api<{ enqueued: number }>('/api/analysis/pending', { method: 'POST' });
export const retryAnalysis = (videoIds?: string[]) =>
  api<{ enqueued: number }>('/api/analysis/retry', { method: 'POST', body: JSON.stringify({ videoIds }) });

// Biblioteca de patrones
export const getPatternOptions = () => api<PatternFilterOptions>('/api/patterns/options');
export const previewPatterns = (f: ReferenceFiltersInput) =>
  api<SelectionPreview>('/api/patterns/preview', { method: 'POST', body: JSON.stringify(f) });
export const listPatternLibraries = () => api<LibrarySummary[]>('/api/patterns');
export const createPatternLibrary = (f: ReferenceFiltersInput) =>
  api<LibrarySummary>('/api/patterns', { method: 'POST', body: JSON.stringify(f) });
export const getPatternLibrary = (id: string) => api<LibraryDetail>(`/api/patterns/${encodeURIComponent(id)}`);
export const regeneratePatternLibrary = (id: string) =>
  api<LibrarySummary>(`/api/patterns/${encodeURIComponent(id)}/regenerate`, { method: 'POST' });
export const patternPromptUrl = (id: string) => `/api/patterns/${encodeURIComponent(id)}/prompt`;

// Guía de estilo
export const getStyleGuideOptions = () => api<StyleGuideOptions>('/api/style-guides/options');
export const getStyleGuideState = () => api<StyleGuideState>('/api/style-guides');
export const createStyleGuide = (req: CreateStyleGuideRequest) =>
  api<StyleGuideSummary>('/api/style-guides', { method: 'POST', body: JSON.stringify(req) });

// Libros y análisis de libro
export const listBooks = () => api<BookSummary[]>('/api/books');
export const uploadBook = (req: UploadBookRequest) =>
  api<BookSummary>('/api/books', { method: 'POST', body: JSON.stringify(req) });
export const getAnalysisOptions = () => api<NewAnalysisOptions>('/api/book-analyses/options');
export const listAnalyses = () => api<AnalysisSummary[]>('/api/book-analyses');
export const createAnalysis = (req: CreateBookAnalysisRequest) =>
  api<AnalysisSummary>('/api/book-analyses', { method: 'POST', body: JSON.stringify(req) });
export const getAnalysis = (id: string) => api<AnalysisDetail>(`/api/book-analyses/${encodeURIComponent(id)}`);

// Chat de mejora, versiones y FINAL → Airtable
const hookPath = (id: string) => `/api/hooks/${encodeURIComponent(id)}`;
const versionPath = (id: string) => `/api/hook-versions/${encodeURIComponent(id)}`;
export const getHookWorkspace = (hookId: string) => api<HookWorkspace>(`${hookPath(hookId)}/workspace`);
export const sendHookChat = (hookId: string, req: ChatRequest) =>
  api<HookWorkspace>(`${hookPath(hookId)}/chat`, { method: 'POST', body: JSON.stringify(req) });
export const retryHookAirtable = (hookId: string) => api<HookWorkspace>(`${hookPath(hookId)}/airtable/retry`, { method: 'POST' });
export const markVersionFinal = (versionId: string, req: MarkFinalRequest = {}) =>
  api<HookWorkspace>(`${versionPath(versionId)}/final`, { method: 'POST', body: JSON.stringify(req) });
export const reviewHookVersion = (versionId: string) => api<HookWorkspace>(`${versionPath(versionId)}/review`, { method: 'POST' });
