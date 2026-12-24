// Plays the short logo films (public/hero/logo-story-*). The rule everywhere:
// the still logo is on the page from the start, and a film only covers it while
// it is really playing. Whatever goes wrong, the still logo is what is left.

type Net = { saveData?: boolean; effectiveType?: string; downlink?: number };
const nav = navigator as Navigator & { connection?: Net; deviceMemory?: number };

/** False for visitors who should keep the still: reduced motion, data saver, 2G. */
export function filmsAllowed(): boolean {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  return !nav.connection?.saveData && !/2g/.test(nav.connection?.effectiveType ?? '');
}

// A phone that proved weak on one page is treated so on the next ones.
const WEAK_KEY = 'film-weak';
function rememberWeak(): void {
  try {
    sessionStorage.setItem(WEAK_KEY, '1');
  } catch {
    // Storage is blocked: it is found out again on the next page.
  }
}
function provedWeak(): boolean {
  try {
    return sessionStorage.getItem(WEAK_KEY) === '1';
  } catch {
    return false;
  }
}

/** Slow connection or weak phone: use the small version of a film. */
function wantsLite(): boolean {
  const net = nav.connection;
  return provedWeak() || net?.effectiveType === '3g' || (net?.downlink ?? 10) < 1.5 || (nav.deviceMemory ?? 8) <= 4 || nav.hardwareConcurrency <= 4;
}

/** Resolves once the page itself has loaded and the browser has a free moment. */
export function pageSettled(): Promise<void> {
  return new Promise((resolve) => {
    const idle = () => ('requestIdleCallback' in window ? requestIdleCallback(() => resolve(), { timeout: 800 }) : setTimeout(resolve, 200));
    if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  });
}

// Each film is downloaded once per page, whole, and played from memory: it can
// not stop halfway to buffer. It also has to be so for Safari, which only plays
// videos from servers that answer range requests; static files here do not.
const files = new Map<string, Promise<string | null>>();
function getFilm(src: string): Promise<string | null> {
  let file = files.get(src);
  if (!file) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 60_000);
    file = fetch(src, { signal: stop.signal, priority: 'low' } as RequestInit)
      .then(async (res) => (res.ok ? URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: 'video/mp4' })) : null))
      .catch(() => null)
      .finally(() => clearTimeout(timer));
    files.set(src, file);
  }
  return file;
}

export interface FilmSource {
  full: string;
  lite?: string;
}

export class Film {
  /** Should it be running now? Set through play() and pause(). */
  private on = false;
  private light = wantsLite();
  private dead = false;
  private replay = 0;
  private loads = 0;
  private errors = 0;
  private counted = { dropped: 0, total: 0 };

  constructor(
    private video: HTMLVideoElement,
    private source: () => FilmSource,
    /** Pause between two showings. */
    private gapMs: number,
    /** Called each time the film starts from the beginning. */
    private onStart: () => void = () => {},
  ) {
    video.muted = true;
    video.addEventListener('playing', () => {
      video.setAttribute('data-ready', '');
      video.parentElement?.setAttribute('data-film-ready', '');
    });
    video.addEventListener('ended', () => {
      this.errors = 0;
      this.checkSmooth();
      clearTimeout(this.replay);
      this.replay = window.setTimeout(() => this.play(true), this.gapMs);
    });
    video.addEventListener('error', () => this.retry());
    // Browsers pause films in a hidden tab; carry on where it stopped.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.on && !video.ended) this.play();
    });
  }

  get ready(): boolean {
    return !this.dead && this.video.hasAttribute('data-ready');
  }

  /** `start`: play at once, or leave it to the replay that is already planned. */
  async load(start = true): Promise<void> {
    if (this.dead) return;
    const mine = ++this.loads;
    const { full, lite } = this.source();
    const url = await getFilm(this.light && lite ? lite : full);
    if (mine !== this.loads) return;
    // Without the small version the one that is there keeps playing.
    if (!url) return start ? this.fail() : undefined;
    this.still();
    this.video.src = url;
    this.counted = { dropped: 0, total: 0 };
    if (this.on && start) this.play(true);
  }

  play(fromStart = false): void {
    this.on = true;
    clearTimeout(this.replay);
    if (this.dead || !this.video.src) return;
    const restart = fromStart || this.video.ended;
    if (restart) this.video.currentTime = 0;
    this.video.play().then(
      () => restart && this.onStart(),
      () => {}, // Refused, for example by battery saver: the still stays.
    );
  }

  pause(): void {
    this.on = false;
    clearTimeout(this.replay);
    this.video.pause();
  }

  private still(): void {
    this.video.removeAttribute('data-ready');
    this.video.parentElement?.removeAttribute('data-film-ready');
  }

  private fail(): void {
    this.dead = true;
    clearTimeout(this.replay);
    this.still();
    this.video.pause();
  }

  // A phone that dropped many frames gets the small film from the next showing
  // on. Never in the middle: a story that has started always runs to its end.
  private checkSmooth(): void {
    const q = this.video.getVideoPlaybackQuality?.();
    if (!q || this.light || !this.source().lite) return;
    const total = q.totalVideoFrames - this.counted.total;
    const dropped = q.droppedVideoFrames - this.counted.dropped;
    this.counted = { dropped: q.droppedVideoFrames, total: q.totalVideoFrames };
    if (total < 90 || dropped / total < 0.25) return;
    this.light = true;
    rememberWeak();
    void this.load(false);
  }

  // Cheap phones sometimes lose the video decoder. Start again a moment later;
  // only after several tries is the still logo left for good.
  private retry(): void {
    this.still();
    if (++this.errors > 3) return this.fail();
    this.light = true;
    clearTimeout(this.replay);
    this.replay = window.setTimeout(() => void this.load(), 1000 * this.errors);
  }
}
