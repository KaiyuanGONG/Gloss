import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { audioFileAt, cleanAudio, lineIndexAt, lineRecorded, lineSeekSecond, lineStarts } from "@/lib/audio-timeline.mjs";
import { meetingAudioBlob, meetingAudioUrl, type SavedAudio, type SavedLine, type SavedMeeting } from "@/lib/history";
import { useTr } from "@/lib/i18n";
import { isWebOnly } from "@/lib/platform";
import { cn } from "@/lib/utils";

const RATES = [1, 1.25, 1.5] as const;

/** "4:05", or "1:02:09" past an hour. */
export function formatDuration(seconds: number) {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(r)}` : `${m}:${two(r)}`;
}

/**
 * The recording of a saved meeting, played in the replay: one <audio> for its
 * current file (a recording is one file unless the page was reloaded during
 * the meeting), positions in seconds of the whole recording, and the line
 * heard at that position. The local server streams each file with Range
 * requests; the browser-only version reads it whole from IndexedDB.
 */
export function useReplayAudio(meeting: SavedMeeting | null) {
  const audio: SavedAudio | undefined = useMemo(() => cleanAudio(meeting?.audio), [meeting]);
  const lines = meeting?.utterances;
  const element = useRef<HTMLAudioElement | null>(null);
  const [file, setFile] = useState(0);
  const [src, setSrc] = useState("");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [rate, setRate] = useState<(typeof RATES)[number]>(1);
  const [failed, setFailed] = useState(false);
  /** Where to go once the file being loaded is ready, and whether to play from there. */
  const pending = useRef<{ local: number; play: boolean } | null>(null);
  const urls = useRef(new Map<string, string>());
  const starts = useMemo(() => lineStarts(lines ?? []), [lines]);

  // Object URLs of the browser-only version live as long as the replay.
  useEffect(() => () => {
    for (const url of urls.current.values()) URL.revokeObjectURL(url);
    urls.current.clear();
  }, [meeting?.id]);
  useEffect(() => {
    setFile(0); setTime(0); setPlaying(false); setStarted(false); setFailed(false);
    pending.current = null;
  }, [meeting?.id]);

  // The address of the current file.
  useEffect(() => {
    if (!meeting || !audio) { setSrc(""); return; }
    const name = audio.files[file]?.name;
    if (!name) return;
    if (!isWebOnly) { setSrc(meetingAudioUrl(meeting.id, name)); return; }
    const cached = urls.current.get(name);
    if (cached) { setSrc(cached); return; }
    const abort = new AbortController();
    meetingAudioBlob(meeting.id, name, abort.signal)
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        urls.current.set(name, url);
        if (!abort.signal.aborted) setSrc(url);
      })
      .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [meeting, audio, file]);

  useEffect(() => {
    if (element.current) element.current.playbackRate = rate;
  }, [rate, src]);

  /** Plays from a second of the whole recording. */
  const seek = useCallback((second: number, play = true) => {
    const el = element.current;
    if (!audio || !el) return;
    const at = audioFileAt(audio, second);
    if (at.index < 0) return;
    setTime(audio.files[at.index].startSec + at.local);
    setStarted(true);
    if (at.index !== file || !src) {
      pending.current = { local: at.local, play };
      setFile(at.index);
      return;
    }
    el.currentTime = at.local;
    if (play) void el.play().catch(() => setPlaying(false));
  }, [audio, file, src]);

  const toggle = useCallback(() => {
    const el = element.current;
    if (!el || !audio) return;
    if (!el.paused) { el.pause(); return; }
    setStarted(true);
    void el.play().catch(() => setPlaying(false));
  }, [audio]);

  /** Plays a line from its first words, when it was said while recording. */
  const listen = useCallback((line: SavedLine) => {
    if (!audio) return;
    seek(lineSeekSecond(audio.segments, line));
  }, [audio, seek]);
  const canListen = useCallback((line: SavedLine) => !!audio && lineRecorded(audio.segments, line), [audio]);
  const active = audio && started ? lineIndexAt(audio.segments, starts, time) : -1;

  const player = audio ? (
    <audio
      ref={element}
      src={src || undefined}
      preload="metadata"
      className="hidden"
      onLoadedMetadata={(e) => {
        const el = e.currentTarget;
        el.playbackRate = rate;
        const next = pending.current;
        pending.current = null;
        if (!next) return;
        el.currentTime = next.local;
        if (next.play) void el.play().catch(() => setPlaying(false));
      }}
      onTimeUpdate={(e) => setTime((audio.files[file]?.startSec ?? 0) + e.currentTarget.currentTime)}
      onPlay={() => setPlaying(true)}
      onPause={() => setPlaying(false)}
      onEnded={() => {
        if (file < audio.files.length - 1) {
          pending.current = { local: 0, play: true };
          setFile(file + 1);
        } else setPlaying(false);
      }}
      onError={() => setFailed(true)}
    />
  ) : null;

  return { audio, player, playing, time, rate, setRate, failed, seek, toggle, listen, canListen, active };
}

/** The compact bar under the transcript: play/pause, position, length and speed. */
export function AudioBar({ state }: { state: ReturnType<typeof useReplayAudio> }) {
  const { tr: t } = useTr();
  const { audio, playing, time, rate, setRate, failed, seek, toggle } = state;
  if (!audio) return null;
  const total = audio.durationSec;
  return (
    <div data-replay-audio className="shrink-0 border-t border-line bg-bg/80 px-3 py-1.5 md:px-6">
      <div className="mx-auto flex w-full max-w-[860px] items-center gap-2">
        <button
          type="button"
          data-action="play-recording"
          onClick={toggle}
          disabled={failed}
          aria-label={playing ? t("暂停录音", "Pause the recording") : t("播放录音", "Play the recording")}
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-fill text-brand-fg transition-opacity hover:opacity-90 disabled:opacity-40 [&_svg]:size-4"
        >
          {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" className="translate-x-px" />}
        </button>
        <span className="w-[4.5ch] shrink-0 text-right font-mono text-[12px] text-muted tabular-nums" data-audio-time>{formatDuration(time)}</span>
        <input
          type="range"
          min={0}
          max={Math.max(total, 0.1)}
          step={0.1}
          value={Math.min(time, total)}
          disabled={failed}
          onChange={(e) => seek(Number(e.target.value), playing)}
          aria-label={t("录音进度", "Recording position")}
          className="h-6 min-w-0 flex-1 cursor-pointer accent-[var(--brand)]"
        />
        <span className="w-[4.5ch] shrink-0 font-mono text-[12px] text-faint tabular-nums" data-audio-total>{formatDuration(total)}</span>
        <div role="radiogroup" aria-label={t("播放速度", "Playback speed")} className="flex shrink-0 items-center rounded-full bg-surface-2 p-0.5">
          {RATES.map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={rate === value}
              onClick={() => setRate(value)}
              className={cn(
                "h-6 rounded-full px-1.5 font-mono text-[12px] tabular-nums transition-colors",
                rate === value ? "bg-surface text-fg shadow-elev-1" : "text-muted hover:text-fg",
              )}
            >
              {value}x
            </button>
          ))}
        </div>
      </div>
      {failed && (
        <p role="alert" className="mx-auto mt-1 w-full max-w-[860px] text-[12px] text-danger">
          {t("录音读取失败，文件可能已被移走或损坏。", "The recording could not be read. Its file may have been moved or damaged.")}
        </p>
      )}
    </div>
  );
}

/**
 * The play/pause icon beside a line. Elsewhere it starts the recording at the
 * line's first words; on the line being played it pauses and resumes. It shows
 * on hover or focus, always on the current line, and faintly on touch screens.
 */
export function ListenButton({ onListen, current, sounding }: { onListen: () => void; current?: boolean; sounding?: boolean }) {
  const { tr: t } = useTr();
  const label = sounding
    ? t("暂停录音", "Pause the recording")
    : current ? t("继续播放录音", "Resume the recording") : t("从这句开始播放录音", "Play the recording from this line");
  return (
    <button
      type="button"
      data-action="listen-line"
      data-sounding={sounding || undefined}
      onClick={(e) => { e.stopPropagation(); onListen(); }}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-full transition-[color,background-color,opacity] hover:bg-brand/10 hover:text-brand focus-visible:opacity-100 focus-visible:shadow-focus [&_svg]:size-3",
        current
          ? "text-brand"
          : "text-faint [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
      )}
    >
      {sounding ? <Pause fill="currentColor" /> : <Play fill="currentColor" className="translate-x-px" />}
    </button>
  );
}
