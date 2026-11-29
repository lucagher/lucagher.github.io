import { createClient } from 'npm:@supabase/supabase-js@2.49.8';
import { maxCsvBytes, parsePredictions } from './predictions.ts';

const responseHeaders = {
  'Access-Control-Allow-Origin': 'https://lucagher.github.io',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
};

const participantFiles = new Set([
  'train.csv',
  'test.csv',
  'submission_template.csv',
]);
const maxBodyBytes = maxCsvBytes * 2;

type GuideGroup = {
  name: string;
  description: string;
  columns: { name: string; description: string }[];
};

class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

async function requestBody(request: Request): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) {
    throw new RequestError(400, 'The request needs a JSON body.');
  }

  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        await reader.cancel().catch(() => undefined);
        throw new RequestError(413, 'The request is too large.');
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } finally {
    reader.releaseLock();
  }

  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // A malformed JSON request should receive the same response as any other invalid body.
  }
  throw new RequestError(400, 'The request needs a JSON object.');
}

function databaseError(error: { code?: string }, action: 'status' | 'submit' | 'create_team'): never {
  if (error.code === '42501') {
    throw new RequestError(403, 'You do not have access to this action.');
  }
  if (action === 'create_team' && error.code === '23505') {
    throw new RequestError(409, 'A team with that name already exists.');
  }
  if (action === 'submit' && error.code === '55000') {
    throw new RequestError(409, 'Submissions are not open yet.');
  }
  if (action === 'submit' && error.code === '22023') {
    throw new RequestError(400, 'Use each row_id from the submission template exactly once.');
  }
  if (action === 'create_team' && error.code === '22023') {
    throw new RequestError(400, 'Enter a team name with 1 to 80 characters.');
  }
  console.error('Music and Emotion database operation failed', action, error.code);
  throw new RequestError(500, 'The challenge is temporarily unavailable.');
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: responseHeaders });
  }
  if (request.method !== 'POST') {
    return json(405, { error: 'Use POST to contact the challenge.' });
  }

  try {
    const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) {
      throw new RequestError(401, 'Sign in to continue.');
    }

    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) {
      console.error('Music and Emotion Supabase configuration is incomplete');
      throw new RequestError(500, 'The challenge is temporarily unavailable.');
    }

    const supabase = createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) {
      throw new RequestError(401, 'Your session is no longer valid. Sign in again.');
    }

    const body = await requestBody(request);
    const action = body.action;
    if (action === 'status' || action === 'download' || action === 'guide') {
      const { data, error } = await supabase.rpc('music_emotion_status', { p_user_id: user.id });
      if (error) databaseError(error, 'status');
      if (!data) {
        throw new RequestError(403, 'Your account is not registered for this challenge.');
      }
      if (action === 'status') {
        return json(200, data);
      }
      if (action === 'guide') {
        const unavailable = new RequestError(503, 'The variable guide is temporarily unavailable.');
        const { data: guideFile, error: storageError } = await supabase.storage
          .from('music-emotion-data')
          .download('v2/variable-reference.json');
        if (storageError || !guideFile) throw unavailable;

        try {
          const guide: { groups: GuideGroup[] } = JSON.parse(await guideFile.text());
          const groups = guide.groups.map(({ name, description, columns }) => {
            if (typeof name !== 'string' || typeof description !== 'string') throw unavailable;
            return {
              name,
              description,
              columns: columns.map(({ name, description }) => {
                if (typeof name !== 'string' || typeof description !== 'string') throw unavailable;
                return { name, description };
              }),
            };
          });
          return json(200, { groups });
        } catch {
          throw unavailable;
        }
      }

      const file = body.file;
      if (typeof file !== 'string' || !participantFiles.has(file)) {
        throw new RequestError(404, 'This challenge file is unavailable.');
      }
      const storagePath = file === 'train.csv' ? 'v2/train.csv' : file;
      const { data: signed, error: storageError } = await supabase.storage
        .from('music-emotion-data')
        .createSignedUrl(storagePath, 60, { download: file });
      if (storageError || !signed?.signedUrl) {
        throw new RequestError(404, 'This challenge file is unavailable.');
      }
      return json(200, { url: signed.signedUrl });
    }

    if (action === 'create_team') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name || [...name].length > 80) {
        throw new RequestError(400, 'Enter a team name with 1 to 80 characters.');
      }
      const { data, error } = await supabase.rpc('music_emotion_create_team', {
        p_user_id: user.id,
        p_name: name,
      });
      if (error) databaseError(error, 'create_team');
      return json(200, data);
    }

    if (action === 'submit') {
      const csv = body.csv;
      if (typeof csv !== 'string') {
        throw new RequestError(400, 'Choose a CSV file containing your predictions.');
      }
      if (new TextEncoder().encode(csv).byteLength > maxCsvBytes) {
        throw new RequestError(413, 'The prediction CSV is larger than 256 KiB.');
      }
      let predictions: ReturnType<typeof parsePredictions>;
      try {
        predictions = parsePredictions(csv);
      } catch (error) {
        throw new RequestError(400, error instanceof Error ? error.message : 'Invalid prediction CSV.');
      }

      const { data, error } = await supabase.rpc('music_emotion_submit', {
        p_user_id: user.id,
        p_predictions: predictions,
      });
      if (error) databaseError(error, 'submit');
      return json(200, data);
    }

    throw new RequestError(400, 'Unknown challenge action.');
  } catch (error) {
    if (error instanceof RequestError) {
      return json(error.status, { error: error.message });
    }
    console.error('Unexpected Music and Emotion request failure');
    return json(500, { error: 'The challenge is temporarily unavailable.' });
  }
});
