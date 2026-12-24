import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, Mic, MicOff, X } from 'lucide-react';
import { useI18n } from '../../i18n/index.tsx';
import { transcribeVoiceSearchApi } from '../../lib/aiApi.ts';

interface VoiceSearchControlProps {
  pharmacyId?: string | null;
  onConfirmQuery: (confirmedQuery: string) => void;
  compact?: boolean;
  className?: string;
}

type VoiceLang = 'en-IN' | 'hi-IN';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const VoiceSearchControl: React.FC<VoiceSearchControlProps> = ({
  pharmacyId,
  onConfirmQuery,
  compact = false,
  className = '',
}) => {
  const { locale, t } = useI18n();
  const [voiceLang, setVoiceLang] = useState<VoiceLang>(locale === 'hi' ? 'hi-IN' : 'en-IN');
  const [status, setStatus] = useState<'idle' | 'listening' | 'recording' | 'transcribing'>('idle');
  const [pendingTranscript, setPendingTranscript] = useState<string>('');
  const [editedQuery, setEditedQuery] = useState<string>('');
  const [detectedSourceLabel, setDetectedSourceLabel] = useState<string>('');
  const [showConfirmBar, setShowConfirmBar] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);

  const recognitionRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const stopTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    setVoiceLang(locale === 'hi' ? 'hi-IN' : 'en-IN');
  }, [locale]);

  const stopAllCapture = () => {
    if (stopTimeoutRef.current !== null) {
      window.clearTimeout(stopTimeoutRef.current);
      stopTimeoutRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore stop errors
      }
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopAllCapture();
    };
  }, []);

  const presentConfirmation = (rawText: string, normalized: string, sourceLabel: string) => {
    const cleanNormalized = normalized.trim() || rawText.trim();
    if (!cleanNormalized) {
      setVoiceNotice(t('ai.voice.fallbackHint'));
      setStatus('idle');
      return;
    }
    setPendingTranscript(rawText.trim());
    setEditedQuery(cleanNormalized);
    setDetectedSourceLabel(sourceLabel);
    setShowConfirmBar(true);
    setVoiceNotice(null);
    setStatus('idle');
  };

  const startAudioServerFallback = async () => {
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setStatus('idle');
      setVoiceNotice(t('ai.voice.fallbackHint'));
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const preferredMime = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      mediaRecorderRef.current = recorder;
      setStatus('recording');
      setVoiceNotice(null);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        if (streamRef.current) {
          for (const track of streamRef.current.getTracks()) track.stop();
          streamRef.current = null;
        }
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        chunksRef.current = [];

        if (blob.size < 256) {
          setStatus('idle');
          setVoiceNotice(t('ai.voice.fallbackHint'));
          return;
        }

        setStatus('transcribing');
        try {
          const buf = await blob.arrayBuffer();
          const audioBase64 = arrayBufferToBase64(buf);
          const res = await transcribeVoiceSearchApi({
            pharmacyId,
            audioBase64,
            mimeType: blob.type || 'audio/webm',
            languageHint: voiceLang,
          });
          presentConfirmation(
            res.transcript,
            res.suggestedQuery,
            `Server AI (${res.detectedLanguage})`
          );
        } catch (err: any) {
          setStatus('idle');
          setVoiceNotice(err?.message || t('ai.voice.fallbackHint'));
        }
      };

      recorder.start();
      // Auto-stop after 7s so counter audio clips stay short and cost-controlled
      stopTimeoutRef.current = window.setTimeout(() => {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      }, 7000);
    } catch {
      setStatus('idle');
      setVoiceNotice(t('ai.voice.fallbackHint'));
    }
  };

  const handleToggleMic = () => {
    if (status === 'listening' || status === 'recording') {
      stopAllCapture();
      if (status === 'listening') {
        setStatus('idle');
      }
      return;
    }

    setVoiceNotice(null);
    const SpeechRec =
      typeof window !== 'undefined'
        ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
        : null;

    if (SpeechRec) {
      try {
        const recognition = new SpeechRec();
        recognition.lang = voiceLang;
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;
        recognitionRef.current = recognition;
        setStatus('listening');

        let resolved = false;
        recognition.onresult = (event: any) => {
          resolved = true;
          const text = String(event?.results?.[0]?.[0]?.transcript || '').trim();
          recognitionRef.current = null;
          presentConfirmation(text, text, `Speech (${voiceLang})`);
        };

        recognition.onerror = (event: any) => {
          recognitionRef.current = null;
          const errType = String(event?.error || '');
          if (errType === 'network' || errType === 'service-not-allowed') {
            void startAudioServerFallback();
            return;
          }
          setStatus('idle');
          setVoiceNotice(t('ai.voice.fallbackHint'));
        };

        recognition.onend = () => {
          recognitionRef.current = null;
          if (!resolved) {
            setStatus((prev) => (prev === 'listening' ? 'idle' : prev));
          }
        };

        recognition.start();
        return;
      } catch {
        // Fall through to audio capture + server transcription
      }
    }

    void startAudioServerFallback();
  };

  const handleConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    const finalQuery = editedQuery.trim();
    if (!finalQuery) return;
    onConfirmQuery(finalQuery);
    setShowConfirmBar(false);
    setPendingTranscript('');
    setEditedQuery('');
  };

  const isBusy = status !== 'idle';

  return (
    <div className={`space-y-2 ${showConfirmBar || voiceNotice ? 'w-full' : ''} ${className}`}>
      <div className="inline-flex items-center rounded-xl border border-slate-300 bg-white overflow-hidden">
        <button
          type="button"
          onClick={() => setVoiceLang((prev) => (prev === 'en-IN' ? 'hi-IN' : 'en-IN'))}
          disabled={isBusy}
          aria-label="Toggle voice recognition language between English and Hindi"
          title={voiceLang === 'en-IN' ? 'Voice: English (India)' : 'Voice: Hindi (India)'}
          className={`px-2.5 py-2 text-[11px] font-bold text-slate-700 bg-slate-50 hover:bg-slate-100 border-r border-slate-300 ${
            compact ? 'min-h-[48px]' : 'min-h-[44px] sm:min-h-[40px]'
          }`}
        >
          {voiceLang === 'hi-IN' ? t('ai.voice.langHi') : t('ai.voice.langEn')}
        </button>

        <button
          type="button"
          onClick={handleToggleMic}
          disabled={status === 'transcribing'}
          aria-label={t('ai.voice.button')}
          className={`px-3 py-2 text-xs font-semibold flex items-center gap-1.5 transition ${
            compact ? 'min-h-[48px]' : 'min-h-[44px] sm:min-h-[40px]'
          } ${
            status === 'listening' || status === 'recording'
              ? 'bg-red-600 text-white hover:bg-red-700'
              : 'bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          {status === 'transcribing' ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin text-teal-700" />
              {!compact && <span>{t('ai.voice.transcribing')}</span>}
            </>
          ) : status === 'listening' || status === 'recording' ? (
            <>
              <MicOff className="w-4 h-4" />
              <span>{t('ai.voice.listening')}</span>
            </>
          ) : (
            <>
              <Mic className="w-4 h-4 text-teal-700" />
              {!compact && <span>{t('ai.voice.button')}</span>}
            </>
          )}
        </button>
      </div>

      {showConfirmBar && (
        <form
          onSubmit={handleConfirm}
          role="region"
          aria-live="polite"
          className="p-3 bg-teal-50 border border-teal-200 rounded-xl space-y-2 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-teal-950">{t('ai.voice.confirmPrompt')}</span>
            {detectedSourceLabel && (
              <span className="text-[10px] font-medium text-teal-800">{detectedSourceLabel}</span>
            )}
          </div>
          {pendingTranscript && pendingTranscript !== editedQuery && (
            <div className="text-[11px] text-teal-800">
              Heard: <span className="font-mono">&ldquo;{pendingTranscript}&rdquo;</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={editedQuery}
              onChange={(e) => setEditedQuery(e.target.value)}
              aria-label="Edit recognized voice search query"
              className="flex-1 min-w-[180px] px-3 py-2 bg-white border border-teal-300 rounded-lg text-xs font-medium text-slate-900 min-h-[40px]"
            />
            <button
              type="submit"
              className="px-3.5 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-lg font-semibold flex items-center gap-1.5 min-h-[40px]"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{t('ai.voice.applySearch')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowConfirmBar(false);
                setEditedQuery('');
                setPendingTranscript('');
              }}
              className="px-3 py-2 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg font-semibold min-h-[40px]"
            >
              {t('ai.voice.discard')}
            </button>
          </div>
        </form>
      )}

      {voiceNotice && (
        <div className="px-3 py-2 bg-slate-100 border border-slate-200 rounded-xl text-[11px] text-slate-700 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>{voiceNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setVoiceNotice(null)}
            aria-label={t('shell.dismiss')}
            className="p-1 text-slate-500 hover:text-slate-800 rounded"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};
