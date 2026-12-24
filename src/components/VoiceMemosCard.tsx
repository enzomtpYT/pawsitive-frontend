import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AudioAttachment } from '../types/models';
import { SyncService } from '../services/syncService';
import { useAudioUrl } from '../utils/audioResolver';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionLike;
}

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function formatDurationMs(ms: number): string {
  const totalSecs = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

const AudioMemoRow: React.FC<{
  memo: AudioAttachment;
  onUpdateTranscript: (id: string, transcript: string) => void;
  onDelete: (id: string) => void;
}> = ({ memo, onUpdateTranscript, onDelete }) => {
  const { t } = useTranslation();
  const audioUrl = useAudioUrl(memo.id, memo.url, memo.mime_type);
  const [editingTranscript, setEditingTranscript] = useState(false);
  const [draftTranscript, setDraftTranscript] = useState(memo.transcript || '');

  return (
    <div
      className="m3-surface-inset"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
          <span className="material-symbols-rounded" style={{ fontSize: 18, color: 'var(--md-sys-color-primary)' }}>
            graphic_eq
          </span>
          <span style={{ fontSize: 12.5, fontWeight: 700 }}>
            {t('ui.voiceMemos.memoRowTitle', { duration: formatDurationMs(memo.duration_ms) })}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="m3-icon-btn"
            aria-label={t('ui.voiceMemos.editTranscript')}
            title={t('ui.voiceMemos.editTranscript')}
            onClick={() => {
              setDraftTranscript(memo.transcript || '');
              setEditingTranscript((v) => !v);
            }}
            style={{ width: 28, height: 28 }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              subtitles
            </span>
          </button>
          <button
            type="button"
            className="m3-icon-btn"
            aria-label={t('ui.voiceMemos.deleteMemo')}
            title={t('ui.voiceMemos.deleteMemo')}
            onClick={() => onDelete(memo.id)}
            style={{ width: 28, height: 28, color: 'var(--md-sys-color-error)' }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              delete
            </span>
          </button>
        </div>
      </div>

      {audioUrl ? (
        <audio
          controls
          src={audioUrl}
          style={{ width: '100%', height: 34 }}
          aria-label={t('ui.voiceMemos.playbackAria', { duration: formatDurationMs(memo.duration_ms) })}
        />
      ) : (
        <div style={{ fontSize: 11.5, color: 'var(--md-sys-color-outline)' }}>
          {t('ui.voiceMemos.encryptedReady')}
        </div>
      )}

      {editingTranscript ? (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type="text"
            value={draftTranscript}
            onChange={(e) => setDraftTranscript(e.target.value)}
            placeholder={t('ui.voiceMemos.transcriptPlaceholder')}
            aria-label={t('ui.voiceMemos.transcriptAria')}
            className="m3-input"
            style={{ flex: 1, padding: '5px 10px', fontSize: 12 }}
          />
          <button
            type="button"
            className="m3-btn-tonal"
            style={{ padding: '4px 10px', fontSize: 12 }}
            onClick={() => {
              onUpdateTranscript(memo.id, draftTranscript.trim());
              setEditingTranscript(false);
            }}
          >
            {t('common.save')}
          </button>
        </div>
      ) : (
        memo.transcript && (
          <p
            style={{
              margin: 0,
              fontSize: 12,
              color: 'var(--md-sys-color-on-surface-variant)',
              fontStyle: 'italic',
            }}
          >
            &ldquo;{memo.transcript}&rdquo;
          </p>
        )
      )}
    </div>
  );
};

interface VoiceMemosCardProps {
  entryId?: string;
  audioNotes: AudioAttachment[];
  onChangeAudioNotes: (next: AudioAttachment[]) => void;
  onAppendDictationToNotes?: (text: string) => void;
}

export const VoiceMemosCard: React.FC<VoiceMemosCardProps> = ({
  entryId,
  audioNotes,
  onChangeAudioNotes,
  onAppendDictationToNotes,
}) => {
  const { t } = useTranslation();
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const recordStartRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const recorderSupported =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // Ignore
        }
      }
    };
  }, []);

  const handleStartRecording = async () => {
    setError(null);
    if (!recorderSupported) {
      setError(t('ui.voiceMemos.errNotSupported'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
      ];
      const supportedType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = supportedType
        ? new MediaRecorder(stream, { mimeType: supportedType })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      mediaRecorderRef.current = recorder;
      recordStartRef.current = Date.now();
      setElapsedMs(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        setRecording(false);
        const durationMs = Math.max(500, Date.now() - recordStartRef.current);
        const blob = new Blob(chunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        if (blob.size === 0) return;

        setUploading(true);
        void SyncService.uploadAudio(blob, durationMs, entryId)
          .then((uploaded) => {
            const nextMemo: AudioAttachment = {
              id: uploaded.id,
              url: uploaded.download_url,
              duration_ms: durationMs,
              mime_type: uploaded.mime_type,
              transcript: null,
              created_at: Date.now(),
            };
            onChangeAudioNotes([...audioNotes, nextMemo]);
          })
          .catch((err) => {
            setError(err instanceof Error ? err.message : t('ui.voiceMemos.errUploadFailed'));
          })
          .finally(() => {
            setUploading(false);
          });
      };

      recorder.start(250);
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        setElapsedMs(Date.now() - recordStartRef.current);
      }, 250);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('ui.voiceMemos.errMicDenied'),
      );
    }
  };

  const handleStopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleToggleDictation = () => {
    setError(null);
    if (dictating && recognitionRef.current) {
      recognitionRef.current.stop();
      setDictating(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError(t('ui.voiceMemos.errSpeechUnavailable'));
      return;
    }

    try {
      const rec = new Ctor();
      rec.lang = navigator.language || 'en-US';
      rec.continuous = false;
      rec.interimResults = false;
      rec.onresult = (ev) => {
        const chunks: string[] = [];
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i].isFinal && ev.results[i][0]?.transcript) {
            chunks.push(ev.results[i][0].transcript.trim());
          }
        }
        const spoken = chunks.join(' ').trim();
        if (spoken && onAppendDictationToNotes) {
          onAppendDictationToNotes(spoken);
        }
      };
      rec.onerror = () => {
        setDictating(false);
      };
      rec.onend = () => {
        setDictating(false);
        recognitionRef.current = null;
      };
      recognitionRef.current = rec;
      rec.start();
      setDictating(true);
    } catch {
      setDictating(false);
      setError(t('ui.voiceMemos.errDictationStart'));
    }
  };

  const handleDeleteMemo = (id: string) => {
    onChangeAudioNotes(audioNotes.filter((m) => m.id !== id));
    void SyncService.deleteAudio(id).catch(() => {
      // Non-fatal if offline; entry update removes reference
    });
  };

  const handleUpdateTranscript = (id: string, transcript: string) => {
    onChangeAudioNotes(
      audioNotes.map((m) => (m.id === id ? { ...m, transcript: transcript || null } : m)),
    );
  };

  return (
    <div className="m3-card" style={{ padding: '14px 16px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: audioNotes.length > 0 || error ? 12 : 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            className="material-symbols-rounded"
            style={{ fontSize: 20, color: 'var(--md-sys-color-primary)' }}
          >
            mic
          </span>
          <span style={{ fontSize: 16, fontWeight: 700 }}>{t('ui.voiceMemos.title')}</span>
          {audioNotes.length > 0 && (
            <span style={{ fontSize: 12, color: 'var(--md-sys-color-outline)' }}>
              ({audioNotes.length})
            </span>
          )}
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {speechSupported && onAppendDictationToNotes && (
            <button
              type="button"
              className={dictating ? 'm3-btn-filled' : 'm3-btn-outlined'}
              onClick={handleToggleDictation}
              style={{ padding: '5px 10px', fontSize: 12 }}
              title={t('ui.voiceMemos.dictateTitle')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                record_voice_over
              </span>
              {dictating ? t('ui.voiceMemos.listening') : t('ui.voiceMemos.dictate')}
            </button>
          )}
          {!recording ? (
            <button
              type="button"
              className="m3-btn-tonal"
              disabled={uploading || !recorderSupported}
              onClick={() => void handleStartRecording()}
              style={{ padding: '5px 10px', fontSize: 12 }}
              title={
                recorderSupported
                  ? t('ui.voiceMemos.recordTitle')
                  : t('ui.voiceMemos.recorderUnavailable')
              }
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                mic
              </span>
              {uploading ? t('ui.voiceMemos.encrypting') : t('ui.voiceMemos.record')}
            </button>
          ) : (
            <button
              type="button"
              className="m3-btn-filled"
              onClick={handleStopRecording}
              style={{
                padding: '5px 10px',
                fontSize: 12,
                background: 'var(--md-sys-color-error)',
                color: 'var(--md-sys-color-on-error)',
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                stop_circle
              </span>
              {t('ui.voiceMemos.stop', { duration: formatDurationMs(elapsedMs) })}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          style={{
            marginBottom: audioNotes.length > 0 ? 10 : 0,
            padding: '8px 12px',
            borderRadius: 10,
            background: 'var(--md-sys-color-error-container)',
            color: 'var(--md-sys-color-on-error-container)',
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          {error}
        </div>
      )}

      {audioNotes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {audioNotes.map((memo) => (
            <AudioMemoRow
              key={memo.id}
              memo={memo}
              onUpdateTranscript={handleUpdateTranscript}
              onDelete={handleDeleteMemo}
            />
          ))}
        </div>
      )}
    </div>
  );
};
