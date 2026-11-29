import { isIP } from 'node:net';
import { createClient } from 'npm:@supabase/supabase-js@2.49.8';

const allowedOrigin = 'https://lucagher.github.io';
const headers = {
  'Access-Control-Allow-Origin': allowedOrigin,
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'Retry-After',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
};

const encoder = new TextEncoder();
const authOptions = {
  autoRefreshToken: false,
  detectSessionInUrl: false,
  persistSession: false,
};

function reply(status: number, body: Record<string, unknown>, retryAfter?: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: retryAfter === undefined ? headers : { ...headers, 'Retry-After': String(retryAfter) },
  });
}

function unavailable() {
  return reply(503, { error: 'Sign-in is temporarily unavailable. Please try again.' });
}

function invalidPassword() {
  return reply(401, { error: 'Password not recognized.' });
}

async function readPassword(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    if (!value || typeof value !== 'object' || !('password' in value)) return null;
    const password = value.password;
    if (typeof password !== 'string' || !password || password.includes('\0')) return null;
    return encoder.encode(password).byteLength <= 72 ? password : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function clientNetwork(request: Request): string {
  // The hosted endpoint sits behind Cloudflare. Ignore client-set forwarding headers.
  const ip = request.headers.get('cf-connecting-ip')?.trim() ?? '';
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return 'unidentified';

  // Group IPv6 privacy addresses by their network prefix.
  const canonical = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const [before, after] = canonical.split('::');
  const first = before ? before.split(':') : [];
  const last = after ? after.split(':') : [];
  const omitted = 8 - first.length - last.length;
  return [...first, ...Array<string>(omitted).fill('0'), ...last].slice(0, 4).join(':');
}

async function sign(key: CryptoKey, value: string): Promise<string> {
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (request) => {
  const origin = request.headers.get('origin');
  if (origin && origin !== allowedOrigin) {
    return reply(403, { error: 'This sign-in page is unavailable.' });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== 'POST') {
    return reply(405, { error: 'Use POST to sign in.' });
  }

  try {
    const password = await readPassword(request);
    if (!password) return invalidPassword();

    const url = Deno.env.get('SUPABASE_URL');
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const publicKey = Deno.env.get('SUPABASE_ANON_KEY');
    const secret = Deno.env.get('MUSIC_EMOTION_LOGIN_KEY');
    if (!url || !serviceKey || !publicKey || !secret || !/^[0-9a-f]{64}$/i.test(secret)) {
      return unavailable();
    }

    const keyBytes = Uint8Array.from(secret.match(/../g)!, (hex) => Number.parseInt(hex, 16));
    const key = await crypto.subtle.importKey(
      'raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
    );
    const privileged = createClient(url, serviceKey, { auth: authOptions });
    const sourceDigest = await sign(key, `source\0${clientNetwork(request)}`);
    const { data: reservation, error: reserveError } = await privileged.rpc('music_emotion_reserve_login', {
      p_source_digest: sourceDigest,
    });
    if (reserveError) return unavailable();
    if (reservation?.retry_after) {
      return reply(429, { error: 'Too many sign-in attempts. Please wait and try again.' }, reservation.retry_after);
    }
    if (!reservation?.id) return unavailable();

    let keepAttempt = false;
    try {
      const passwordDigest = await sign(key, password);
      const { data: identity, error: lookupError } = await privileged.rpc('music_emotion_password_identity', {
        p_password_digest: passwordDigest,
      });
      if (lookupError) return unavailable();
      if (!identity?.user_id || !identity?.email) {
        keepAttempt = true;
        return invalidPassword();
      }

      const login = createClient(url, publicKey, { auth: authOptions });
      const { data, error } = await login.auth.signInWithPassword({ email: identity.email, password });
      if (error?.status === 429) {
        return reply(429, { error: 'Too many sign-in attempts. Please wait and try again.' }, 60);
      }
      if (error && (!error.status || error.status >= 500)) return unavailable();
      if (!data.session || data.user?.id !== identity.user_id) {
        keepAttempt = true;
        return invalidPassword();
      }
      return reply(200, {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
      });
    } finally {
      if (!keepAttempt) {
        await privileged.rpc('music_emotion_release_login', { p_reservation_id: reservation.id })
          .then(() => undefined, () => undefined);
      }
    }
  } catch {
    return unavailable();
  }
});
