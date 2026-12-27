/**
 * Voice ordering helpers built on the browser Web Speech API:
 *  - speech in: SpeechRecognition (en-IN, falls back to the browser default)
 *  - speech out: speechSynthesis with an Indian-English voice when available
 *
 * Everything degrades gracefully: `createVoiceRecognizer` returns null in browsers
 * without speech recognition, and `isSpeechOutputSupported` guards synthesis.
 */

export interface VoiceRecognizer {
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface RecognitionAlternative {
  transcript: string;
}

interface RecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: RecognitionAlternative;
}

interface RecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: RecognitionResult;
  };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isVoiceInputSupported(): boolean {
  return getRecognitionCtor() !== null;
}

export function isVoiceOutputSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function createVoiceRecognizer(handlers: {
  onInterim?: (text: string) => void;
  onFinal: (text: string) => void;
  onError?: (message: string) => void;
  onListeningChange?: (listening: boolean) => void;
}): VoiceRecognizer | null {
  const Ctor = getRecognitionCtor();
  if (!Ctor) return null;
  const recognition = new Ctor();
  recognition.lang = 'en-IN';
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  let finalText = '';
  let stopped = false;

  recognition.onstart = () => {
    handlers.onListeningChange?.(true);
  };

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const transcript = result?.[0]?.transcript ?? '';
      if (result.isFinal) finalText += `${transcript} `;
      else interim += transcript;
    }
    if (interim) handlers.onInterim?.(`${finalText}${interim}`.trim());
  };

  recognition.onerror = (event) => {
    const code = event.error ?? '';
    if (code === 'aborted') return;
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      handlers.onError?.('Microphone access was blocked. Allow the mic in your browser settings and try again.');
    } else if (code === 'no-speech') {
      handlers.onError?.("I didn't catch that — tap the mic and try speaking again.");
    } else if (code === 'network') {
      handlers.onError?.('Speech recognition needs a network connection in this browser.');
    } else {
      handlers.onError?.("Couldn't hear that clearly. Try again or type your message.");
    }
  };

  recognition.onend = () => {
    handlers.onListeningChange?.(false);
    const text = finalText.trim();
    finalText = '';
    if (!stopped && text) handlers.onFinal(text);
  };

  return {
    start: () => {
      stopped = false;
      finalText = '';
      try {
        recognition.start();
      } catch {
        // start() throws if called while already running; ignore.
      }
    },
    stop: () => {
      stopped = true;
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    },
    abort: () => {
      stopped = true;
      try {
        recognition.abort();
      } catch {
        // ignore
      }
    },
  };
}

export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_~>#|]/g, '')
    .replace(/₹\s*/g, ' rupees ')
    .replace(/[⚠️🎉🙏👋✅❌•]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

let cachedVoices: SpeechSynthesisVoice[] = [];

function pickVoice(): SpeechSynthesisVoice | null {
  if (!isVoiceOutputSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length > 0) cachedVoices = voices;
  const pool = cachedVoices;
  if (pool.length === 0) return null;
  return (
    pool.find((v) => /^en[-_]IN$/i.test(v.lang)) ??
    pool.find((v) => /^en[-_]IN/i.test(v.lang) && /female|priya|heera|raveena/i.test(v.name)) ??
    pool.find((v) => /^en/i.test(v.lang) && /google|natural|online/i.test(v.name)) ??
    pool.find((v) => /^en/i.test(v.lang)) ??
    null
  );
}

export function stopSpeaking(): void {
  if (!isVoiceOutputSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

export function speakText(text: string, options: { onStart?: () => void; onEnd?: () => void } = {}): boolean {
  if (!isVoiceOutputSupported()) return false;
  const clean = stripMarkdownForSpeech(text);
  if (!clean) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean.slice(0, 1800));
    utterance.lang = 'en-IN';
    utterance.rate = 1.03;
    utterance.pitch = 1.02;
    utterance.volume = 1;
    const voice = pickVoice();
    if (voice) utterance.voice = voice;
    utterance.onstart = () => options.onStart?.();
    utterance.onend = () => options.onEnd?.();
    utterance.onerror = () => options.onEnd?.();
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    options.onEnd?.();
    return false;
  }
}

/** Warm up the voice list (Chrome loads it asynchronously). */
export function primeVoices(): void {
  if (!isVoiceOutputSupported()) return;
  try {
    const voices = window.speechSynthesis.getVoices();
    if (voices.length > 0) cachedVoices = voices;
    window.speechSynthesis.onvoiceschanged = () => {
      cachedVoices = window.speechSynthesis.getVoices();
    };
  } catch {
    // ignore
  }
}
