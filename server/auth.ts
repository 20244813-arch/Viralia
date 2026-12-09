import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { env } from './env.js';

// Login con la contraseña compartida del equipo (APP_PASSWORD).
// La sesión es una cookie firmada con HMAC: "<expira>.<firma>".
// La clave de firma se deriva de APP_PASSWORD, así que cambiar la contraseña cierra todas las sesiones.

const COOKIE = 'viralia_session';
const SESSION_DAYS = 14;
const key = createHash('sha256').update(`viralia-session:${env.APP_PASSWORD}`).digest();

const sign = (payload: string) => createHmac('sha256', key).update(payload).digest('base64url');

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function createToken(): string {
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  return `${expires}.${sign(String(expires))}`;
}

function isValidToken(token: unknown): boolean {
  if (typeof token !== 'string') return false;
  const [expires, signature] = token.split('.');
  if (!expires || !signature) return false;
  if (!safeEqual(signature, sign(expires))) return false;
  return Number(expires) > Date.now();
}

export function isAuthenticated(req: Request): boolean {
  return isValidToken(req.cookies?.[COOKIE]);
}

/** Protege las rutas /api (excepto las públicas). */
export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (isAuthenticated(req)) return next();
  res.status(401).json({ error: 'No autenticado' });
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera 15 minutos.' },
});

const LoginBody = z.object({ password: z.string().min(1).max(200) });

export const authRouter = Router();

authRouter.post('/login', loginLimiter, (req, res) => {
  const body = LoginBody.safeParse(req.body);
  if (!body.success || !safeEqual(body.data.password, env.APP_PASSWORD)) {
    res.status(401).json({ error: 'Contraseña incorrecta' });
    return;
  }
  res.cookie(COOKIE, createToken(), {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: '/',
  });
  res.json({ ok: true });
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});
