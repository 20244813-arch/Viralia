// Tipos compartidos entre el servidor y la web.

export type AiMode = 'mock' | 'live';

export interface MeResponse {
  authenticated: boolean;
  aiMode: AiMode;
}
