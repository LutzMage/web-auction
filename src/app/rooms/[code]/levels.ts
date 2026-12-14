// Who is speaking: one AudioContext for the page, and an AnalyserNode per audio track (the page's own included), read
// ten times a second. Plain code, apart from React: the hook gives it the tracks and takes the set of speakers.

const POLL_MS = 100;
// Root-mean-square of the signal, 0 to 1 (about -38 dB). Room hiss after noise suppression reads about 0.006, and Chromium's
// fake microphone, the quietest source we meet, peaks near 0.02; a voice is well above both.
const THRESHOLD = 0.012;
// The ring stays on this long after the level drops, so it can't flash more than 3 times a second (the guidelines' rule).
const HOLD_MS = 400;

type Tap = { analyser: AnalyserNode; source: MediaStreamAudioSourceNode; data: Uint8Array<ArrayBuffer>; until: number };

export class Levels {
  private ctx: AudioContext | null = null;
  private taps = new Map<string, Tap>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private speaking = new Set<string>();

  constructor(private onChange: (speaking: ReadonlySet<string>) => void) {}

  // A browser starts the context suspended until the player has clicked or pressed something: call this from those.
  resume() {
    if (this.ctx?.state === "suspended") void this.ctx.resume().catch(() => {});
  }

  add(key: string, track: MediaStreamTrack) {
    this.remove(key);
    this.ctx ??= new AudioContext();
    this.resume();
    const source = this.ctx.createMediaStreamSource(new MediaStream([track]));
    const analyser = this.ctx.createAnalyser();
    // 2048 samples is about 43 ms: wide enough that a short sound isn't missed between two reads.
    analyser.fftSize = 2048;
    // Not connected to the speakers: the sound plays from the audio element, and this only listens.
    source.connect(analyser);
    this.taps.set(key, { analyser, source, data: new Uint8Array(analyser.fftSize), until: 0 });
    this.timer ??= setInterval(() => this.poll(), POLL_MS);
  }

  remove(key: string) {
    const tap = this.taps.get(key);
    if (!tap) return;
    tap.source.disconnect();
    this.taps.delete(key);
    if (this.taps.size === 0 && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.publish();
  }

  close() {
    for (const key of [...this.taps.keys()]) this.remove(key);
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  private poll() {
    const now = Date.now();
    for (const tap of this.taps.values()) {
      tap.analyser.getByteTimeDomainData(tap.data);
      let sum = 0;
      for (const v of tap.data) sum += ((v - 128) / 128) ** 2;
      const rms = Math.sqrt(sum / tap.data.length);
      if (rms > THRESHOLD) tap.until = now + HOLD_MS;
    }
    this.publish(now);
  }

  // Tells the hook only when the set of speakers changed, so a quiet room doesn't render ten times a second.
  private publish(now = Date.now()) {
    const next = new Set<string>();
    for (const [key, tap] of this.taps) if (tap.until > now) next.add(key);
    if (next.size === this.speaking.size && [...next].every((k) => this.speaking.has(k))) return;
    this.speaking = next;
    this.onChange(next);
  }
}
