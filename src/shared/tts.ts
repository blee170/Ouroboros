/**
 * Natural voices for announcements: the owner's own TTS subscription (a Gemini, OpenAI or ElevenLabs API key),
 * a Voicebox app running on this PC (no key), or the Windows voices built into the renderer. Pure: request shapes and response parsing are unit-tested;
 * main does the fetch, the renderer plays the bytes.
 */
import type { AppSettings } from './types'

export type TtsEngine = 'windows' | 'gemini' | 'openai' | 'elevenlabs' | 'voicebox'

export interface TtsSettings {
  engine: TtsEngine
  /** Voice name (Gemini: Kore…; OpenAI: coral…; ElevenLabs: a voice id; Voicebox: a profile name). Empty = the engine's default. */
  voice: string
  /** Delivery hint (Gemini speech_metadata style, OpenAI instructions). Ignored by ElevenLabs, Voicebox and Windows. */
  style: string
}

export interface TtsEngineInfo {
  label: string
  defaultVoice: string
  voiceHint: string
  keyHint: string
}

export const TTS_ENGINES: Record<TtsEngine, TtsEngineInfo> = {
  windows: { label: 'Windows voice (offline, no key)', defaultVoice: '', voiceHint: '', keyHint: '' },
  gemini: { label: 'Gemini TTS (Google AI Studio key, free tier)', defaultVoice: 'Kore', voiceHint: 'Kore, Zephyr, Puck, Achird, Sulafat…', keyHint: 'API key from aistudio.google.com/app/apikey' },
  openai: { label: 'OpenAI gpt-4o-mini-tts', defaultVoice: 'coral', voiceHint: 'coral, alloy, nova, onyx, sage…', keyHint: 'API key from platform.openai.com' },
  elevenlabs: { label: 'ElevenLabs multilingual v2', defaultVoice: '21m00Tcm4TlvDq8ikWAM', voiceHint: 'voice id (Voices → ⋯ → Copy voice ID); default: Rachel', keyHint: 'xi-api-key from elevenlabs.io' },
  voicebox: { label: 'Voicebox (local app, your own voice)', defaultVoice: '', voiceHint: 'profile name from Voicebox (empty = the default profile set in Voicebox → Settings → MCP); the profile sets the language', keyHint: '' }
}

/** Voicebox's local API; it listens on 127.0.0.1 only and takes no key. */
export const VOICEBOX_URL = 'http://127.0.0.1:17493'

/** A Voicebox route under its API for one generation id. */
export function voiceboxUrl(route: 'history' | 'audio' | 'cancel', id: string): string {
  const safe = encodeURIComponent(id)
  return route === 'cancel' ? `${VOICEBOX_URL}/generate/${safe}/cancel` : `${VOICEBOX_URL}/${route}/${safe}`
}

/** Voicebox's generation settings (GET): its Autoplay switch lives here. */
export const VOICEBOX_SETTINGS_URL = `${VOICEBOX_URL}/settings/generation`

/** Told with the clip when Voicebox's own Autoplay is on: it plays every clip itself, so each announcement is heard twice. */
export const VOICEBOX_AUTOPLAY_NOTE = 'Voicebox also played that clip itself: its "Autoplay on generate" switch (Voicebox → Settings) is on, so every announcement is heard twice until you turn it off there.'

/** True when Voicebox's generation settings say it plays each new clip itself (autoplay_on_generate). Any other shape counts as off. */
export function voiceboxAutoplay(json: unknown): boolean {
  return typeof json === 'object' && json !== null && (json as Record<string, unknown>).autoplay_on_generate === true
}

/** The engines Voicebox 0.5.0's /generate takes (its OpenAPI pattern). */
const VOICEBOX_ENGINES = new Set(['qwen', 'qwen_custom_voice', 'luxtts', 'chatterbox', 'chatterbox_turbo', 'tada', 'kokoro'])

export interface VoiceboxProfile {
  id: string
  /** the engine the profile was made for: /generate refuses any other ("Preset profile … only supports engine 'kokoro'") */
  engine: string
  /** the profile's language code, when Voicebox knows one it accepts */
  language?: string
}

/**
 * The profile named in Settings (by name, case-insensitively, or by id) out of Voicebox's /profiles list, with the
 * engine and language /generate needs. Undefined when the list has no such profile.
 */
export function voiceboxProfile(list: unknown, nameOrId: string): VoiceboxProfile | undefined {
  if (!Array.isArray(list)) return undefined
  const want = nameOrId.trim().toLowerCase()
  if (!want) return undefined
  const p = list.find((x) => x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' && ((x as { id: string }).id === nameOrId.trim() || String((x as { name?: unknown }).name ?? '').toLowerCase() === want)) as
    | { id: string; default_engine?: unknown; preset_engine?: unknown; language?: unknown }
    | undefined
  if (!p) return undefined
  // a preset is bound to its engine (/generate refuses any other); default_engine is free text in Voicebox, so only
  // a name /generate accepts is passed, else Voicebox's own default (qwen) applies
  const engine = [p.preset_engine, p.default_engine].find((e): e is string => typeof e === 'string' && VOICEBOX_ENGINES.has(e)) ?? 'qwen'
  const language = typeof p.language === 'string' && /^[a-z]{2}$/.test(p.language) ? p.language : undefined
  return { id: p.id, engine, language }
}

/**
 * A Voicebox generation record (from /generate, then /history/{id} while polling): /generate answers at once with
 * "generating", the audio exists once the status is "completed", "failed" carries the reason. Anything else
 * (a "not_found" status) is a failure. Undefined when the JSON is not a record.
 */
export function voiceboxGeneration(json: unknown): { id: string; status: 'generating' | 'completed' | 'failed'; error?: string } | undefined {
  const j = json as { id?: unknown; status?: unknown; error?: unknown } | null
  if (!j || typeof j !== 'object' || typeof j.id !== 'string' || !j.id) return undefined
  const status = typeof j.status === 'string' ? j.status : ''
  const error = typeof j.error === 'string' && j.error ? j.error : undefined
  if (status === 'completed') return { id: j.id, status, error }
  // only the end states are failures: the record also passes through loading_model (the first clip after a backend
  // switch, measured on the CUDA backend 2026-10-30) and whatever else a later Voicebox adds before generating
  if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'error' || status === 'not_found') return { id: j.id, status: 'failed', error: error ?? status }
  return { id: j.id, status: 'generating', error }
}

export const DEFAULT_STYLE = 'calm and friendly, like a colleague letting you know'

export function ttsSettings(s: Pick<AppSettings, 'ttsEngine' | 'ttsVoice' | 'ttsStyle'>): TtsSettings {
  const engine: TtsEngine = s.ttsEngine && s.ttsEngine in TTS_ENGINES ? s.ttsEngine : 'windows'
  // only OpenAI gets a default style: Gemini's voice drifts with every word of style it is sent (Google's own
  // guidance is an empty style, or one short constant), and the other engines ignore it
  return { engine, voice: (s.ttsVoice ?? '').trim() || TTS_ENGINES[engine].defaultVoice, style: (s.ttsStyle ?? '').trim() || (engine === 'openai' ? DEFAULT_STYLE : '') }
}

export interface TtsRequest {
  url: string
  headers: Record<string, string>
  body: string
  /** How the response carries the audio: raw bytes, JSON with base64 inside (Gemini), or a generation record to poll and then fetch (Voicebox). */
  response: 'bytes' | 'gemini-json' | 'voicebox-json'
  mime: string
}

export const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts'

/** The HTTP request that turns `text` into audio with the chosen engine; the key goes in a header, never the URL. */
export function buildTtsRequest(engine: Exclude<TtsEngine, 'windows'>, text: string, s: TtsSettings, key: string, voicebox?: VoiceboxProfile): TtsRequest {
  switch (engine) {
    case 'gemini':
      return {
        url: 'https://generativelanguage.googleapis.com/v1beta/interactions',
        headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: GEMINI_TTS_MODEL,
          input: [{ type: 'user_input', content: [{ type: 'text', text, ...(s.style ? { annotations: [{ type: 'speech_metadata', style: s.style }] } : {}) }] }],
          response_format: { type: 'audio' },
          generation_config: { speech_config: [{ voice: s.voice }] }
        }),
        response: 'gemini-json',
        mime: 'audio/wav'
      }
    case 'openai':
      return {
        url: 'https://api.openai.com/v1/audio/speech',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4o-mini-tts', input: text, voice: s.voice, instructions: s.style, response_format: 'mp3' }),
        response: 'bytes',
        mime: 'audio/mpeg'
      }
    case 'voicebox':
      // /generate only makes the clip (/speak would also play it through Voicebox's own speakers, on top of ours);
      // it wants the profile's id and engine, which main looks up with voiceboxProfile first
      if (!voicebox) throw new Error('Voicebox needs a resolved profile')
      return {
        url: `${VOICEBOX_URL}/generate`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ profile_id: voicebox.id, text, engine: voicebox.engine, ...(voicebox.language ? { language: voicebox.language } : {}) }),
        response: 'voicebox-json',
        mime: 'audio/wav'
      }
    case 'elevenlabs':
      return {
        url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(s.voice)}?output_format=mp3_44100_128`,
        headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
        body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
        response: 'bytes',
        mime: 'audio/mpeg'
      }
  }
}

/** Base64 audio out of a Gemini Interactions response: the last model_output audio part (or the output_audio shortcut). */
export function geminiAudioData(json: unknown): string | undefined {
  const j = json as { steps?: Array<{ type?: string; content?: Array<{ type?: string; data?: string }> }>; output_audio?: { data?: string } }
  const parts = (j?.steps ?? []).filter((st) => st?.type === 'model_output').flatMap((st) => st.content ?? [])
  const last = [...parts].reverse().find((p) => p?.type === 'audio' && typeof p.data === 'string')
  return last?.data ?? (typeof j?.output_audio?.data === 'string' ? j.output_audio.data : undefined)
}

/** The most one request carries: a runaway text must not turn into one long, billed request. Main refuses more rather than cut it. */
export const MAX_TTS_CHARS = 300

/**
 * The most one spoken piece of a long text carries, so the longest sentence that is said whole: pieces only break at
 * sentence ends, and only a sentence longer than this is cut. A heavy local voice (Voicebox "Sohee", a qwen clone, on
 * an RTX 4090) took 0.65 to 1.58 s a character (measured 2026-11-28): 80 characters take up to 126 s, inside main's
 * Voicebox wait of 2 s a character, and its clip (about 0.16 s of audio a character) far under the 30 s the renderer
 * gives one clip. 80 also fits every announcement whole (ANNOUNCE_TITLE_MAX).
 */
export const SPEECH_PIECE_MAX = 80
/** A sentence shorter than this joins its neighbour: a lone "네." is not worth a request of its own. */
const SPEECH_PIECE_MIN = 20
/**
 * Where a sentence ends: its marks (an ellipsis run whole, closing quotes and brackets with it) and the space after
 * them unless a lowercase word follows ("e.g. this", "ready... but"); a CJK full stop, space or not; a line break.
 * A decimal point or a version (1.5, v0.20.8) has no space after its dot, so it never ends one.
 */
const SENTENCE_END = /[.!?…]+[)\]"'”’」』]*\s+(?![\sa-z])|[。！？]+[)\]"'”’」』]*\s*|\n\s*/g

/**
 * Long text in the pieces it is spoken in, in order: each at most `max` characters, broken at sentence ends, a short
 * sentence joined to its neighbour, a sentence longer than `max` broken at a comma or a space. Every word reaches a
 * piece; only whitespace between pieces is dropped. A text that fits in one piece is that one piece.
 */
export function speechPieces(text: string, limit = SPEECH_PIECE_MAX): string[] {
  // a cut needs room for one character: below that (0, negative, NaN) no cut would ever move on
  const max = Math.max(1, Math.floor(limit) || 0)
  const all = text.trim()
  if (all.length <= max) return all ? [all] : []
  // sentences exactly as written (marks and the space after them included), so the pieces put back together are the text
  const sentences: string[] = []
  let from = 0
  for (const m of all.matchAll(SENTENCE_END)) {
    sentences.push(all.slice(from, m.index + m[0].length))
    from = m.index + m[0].length
  }
  if (from < all.length) sentences.push(all.slice(from))
  // a short sentence waits for the next one; when that has no room it joins the one before, else it goes alone
  const pieces: string[] = []
  let carry = ''
  const flush = (): void => {
    if (pieces.length && (pieces[pieces.length - 1] + carry).trim().length <= max) pieces[pieces.length - 1] += carry
    else pieces.push(carry)
    carry = ''
  }
  for (const s of sentences.flatMap((s) => cutLong(s, max))) {
    if (carry && (carry + s).trim().length > max) flush()
    carry += s
    if (carry.trim().length >= SPEECH_PIECE_MIN) {
      pieces.push(carry)
      carry = ''
    }
  }
  if (carry) flush()
  return pieces.map((p) => p.trim()).filter(Boolean)
}

/** An ASCII comma only with a space after it, so 1,000 stays whole; a CJK comma takes none. */
const COMMA = /,\s+|[，、]\s*/g
const SPACE = /\s+/g

/**
 * A sentence longer than `max` cut at its last comma that leaves both sides at least a short sentence long, else at
 * such a space: filled to the brim, a Korean sentence would leave its verb alone. Else at the last space that fits;
 * only a single word longer than `max` is cut inside, between whole characters.
 */
function cutLong(sentence: string, max: number): string[] {
  const out: string[] = []
  let rest = sentence
  while (rest.trim().length > max) {
    const len = rest.trimEnd().length
    const fair = (end: number): boolean => end >= SPEECH_PIECE_MIN && end <= max && len - end >= SPEECH_PIECE_MIN
    const at = lastEnd(rest, COMMA, fair) ?? lastEnd(rest, SPACE, fair) ?? lastEnd(rest, SPACE, (end) => end <= max) ?? wholeStart(rest, max)
    out.push(rest.slice(0, at))
    rest = rest.slice(at)
  }
  out.push(rest)
  return out
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * How long the start of `s` is that holds only whole characters (an emoji with its joiners and skin tone is one) and
 * is at most `max` long; never less than the first character, so a cut always moves on.
 */
export function wholeStart(s: string, max: number): number {
  let end = 0
  for (const { index, segment } of graphemes.segment(s)) {
    if (end > 0 && index + segment.length > max) break
    end = index + segment.length
  }
  return end
}

/** Of the places `re` matches in `s`, the last end that `ok` allows. */
function lastEnd(s: string, re: RegExp, ok: (end: number) => boolean): number | undefined {
  let last: number | undefined
  for (const m of s.matchAll(re)) if (ok(m.index + m[0].length)) last = m.index + m[0].length
  return last
}

export interface PieceVoice<Clip> {
  /** asks the engine for one piece's clip; rejects when it cannot */
  make: (text: string) => Promise<Clip>
  /** plays one clip; resolves when it has been heard */
  play: (clip: Clip) => Promise<void>
  /** says the pieces from `from` on another way (the Windows voice) */
  fallback: (from: number) => Promise<void>
}

/**
 * How long the speaker may stay silent between two pieces before the rest is said another way. A cloud engine makes
 * a piece in seconds, and main gives its request 20 s from when it was sent, while the piece before still played: for
 * it this limit never comes first. A slow local voice ("Sohee": 0.65 to 1.58 s a character to make, 0.16 s to play,
 * measured 2026-11-28) leaves about 0.49 to 1.42 s of silence a character of the next sentence: 20 s keeps her voice
 * for sentences up to about 40 characters at her best, and ends minute-long gaps in a reading.
 */
export const SPEECH_SILENCE_MS = 20_000

/**
 * The silence limit for an engine. Voicebox has none: the owner would rather wait for the voice he chose than hear the
 * Windows one mid-reading (2026-11-29), so its next sentence plays once Voicebox has made it, however long that takes
 * (main still gives up on a generation that never ends, and a failed one still goes to the Windows voice).
 */
export function speechSilenceMs(engine: TtsEngine): number | undefined {
  return engine === 'voicebox' ? undefined : SPEECH_SILENCE_MS
}

export interface PieceBounds {
  /** once a piece has been heard, how long the next may take to be ready before every piece left goes to `fallback` */
  silenceMs?: number
  /** once aborted, nothing more is played or asked for: the open request is waited out, its clip never played */
  signal?: AbortSignal
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const settled = (p: Promise<unknown>): Promise<void> => p.then(() => undefined, () => undefined)

/** A request's clip or error, or 'quiet' when `ms` passes first (no `ms`: no limit). */
async function ready<Clip>(request: Promise<Clip>, ms: number | undefined): Promise<{ clip: Clip } | { error: string } | 'quiet'> {
  const outcome = request.then(
    (clip) => ({ clip }),
    (err: unknown) => ({ error: message(err) })
  )
  if (ms === undefined) return outcome
  let timer: ReturnType<typeof setTimeout> | undefined
  const quiet = new Promise<'quiet'>((resolve) => {
    timer = setTimeout(() => resolve('quiet'), ms)
  })
  try {
    return await Promise.race([outcome, quiet])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Says `pieces` in order: piece N+1 is being made while piece N plays, and never more than one request is open, so
 * a local GPU is not asked for two clips at once. The first piece that cannot be made or played, or that is not ready
 * `silenceMs` after the piece before it was heard, is said with every piece after it through `fallback`, and why is
 * returned. A request still open then is waited out, so whatever is said next does not ask for a second clip
 * meanwhile; the same after `signal` aborts, which ends it after the piece playing. Resolves when the last piece has
 * been heard, or once it has ended that way.
 */
export async function speakPieces<Clip>(pieces: readonly string[], v: PieceVoice<Clip>, bounds: PieceBounds = {}): Promise<{ error?: string }> {
  const stopped = (): boolean => bounds.signal?.aborted === true
  if (!pieces.length || stopped()) return {}
  // a make that throws at once is a piece that failed, on its own turn
  const make = (i: number): Promise<Clip> => {
    const clip = new Promise<Clip>((resolve) => resolve(v.make(pieces[i])))
    // it is awaited on its turn; until then a failure must not count as unhandled
    clip.catch(() => undefined)
    return clip
  }
  let next = make(0)
  for (let i = 0; i < pieces.length; i++) {
    // the first piece has no piece before it to be silent after
    const got = await ready(next, i > 0 ? bounds.silenceMs : undefined)
    if (stopped()) {
      await settled(next)
      return {}
    }
    if (got === 'quiet') {
      await Promise.all([v.fallback(i), settled(next)])
      return { error: `the next piece was not ready ${(bounds.silenceMs ?? 0) / 1000} s after the last one was heard` }
    }
    if ('error' in got) {
      await v.fallback(i)
      return { error: got.error }
    }
    const ahead = i + 1 < pieces.length ? make(i + 1) : undefined
    try {
      await v.play(got.clip)
    } catch (err) {
      const stop = stopped()
      await Promise.all([stop ? undefined : v.fallback(i), ahead && settled(ahead)])
      return stop ? {} : { error: message(err) }
    }
    if (ahead) next = ahead
  }
  return {}
}

/**
 * One utterance of the Windows voice: `start` begins it and calls `done` once it has been said. Resolves then, after
 * `watchdogMs` (Chromium does not always fire `end`), or at once when `signal` aborts, which `cancel`s the voice. An
 * utterance already over is never cancelled: `cancel` drops whatever the voice is saying, maybe the next text.
 */
export function windowsUtterance(start: (done: () => void) => void, watchdogMs: number, cancel: () => void, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(watchdog)
      signal?.removeEventListener('abort', stop)
      resolve()
    }
    const stop = (): void => {
      cancel()
      finish()
    }
    const watchdog = setTimeout(finish, watchdogMs)
    signal?.addEventListener('abort', stop)
    start(finish)
  })
}

/** Only audio goes into the cache: a 200 with an HTML or JSON body would otherwise be replayed as a broken clip forever. */
export function looksLikeAudio(bytes: Uint8Array, mime: string): boolean {
  if (bytes.length < 4) return false
  if (mime === 'audio/wav') return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 // RIFF
  return (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) // ID3 tag or an MPEG frame
}

/** Headerless 16-bit mono PCM (Gemini's L16 shape) wrapped as a WAV file the renderer can play. */
export function wavFromPcm16(pcm: Uint8Array, sampleRate = 24_000): Uint8Array {
  const out = new Uint8Array(44 + pcm.length)
  const v = new DataView(out.buffer)
  const tag = (at: number, s: string): void => {
    for (let i = 0; i < 4; i++) out[at + i] = s.charCodeAt(i)
  }
  tag(0, 'RIFF')
  v.setUint32(4, 36 + pcm.length, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  tag(36, 'data')
  v.setUint32(40, pcm.length, true)
  out.set(pcm, 44)
  return out
}

/** One line for the Settings dialog when an engine rejects the request. */
export function ttsError(engine: TtsEngine, status: number, bodyText: string): string {
  let detail = bodyText
  try {
    // Gemini / OpenAI wrap the reason in { error: { message } } (Gemini inside an array), ElevenLabs in { detail: { message } }
    const parsed = JSON.parse(bodyText) as unknown
    const j = (Array.isArray(parsed) ? parsed[0] : parsed) as { error?: { message?: string } | string; detail?: { message?: string } | string; message?: string }
    const inner = [j?.error, j?.detail].map((e) => (typeof e === 'string' ? e : e?.message)).find(Boolean)
    detail = inner ?? j?.message ?? bodyText
  } catch {
    // not JSON: keep the text
  }
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 200)
  if (status === 401 || status === 403 || /api key not valid|invalid api key|incorrect api key/i.test(detail)) return `${TTS_ENGINES[engine].label}: key rejected (${status}). ${detail}`
  if (status === 429) return `${TTS_ENGINES[engine].label}: rate limit or quota (429). ${detail}`
  return `${TTS_ENGINES[engine].label}: HTTP ${status}. ${detail}`
}
