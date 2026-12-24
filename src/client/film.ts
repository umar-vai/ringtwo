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

// Only one film runs at a time on a page. Two at once is what makes a cheap
// phone stutter, and one after the other also reads better.
let current: Film | null = null;
const queue = new Set<Film>();
// The home page slide goes first; the small logos wait this long for it.
let leadUntil = 0;
let leadTimer = 0;

/** Called at once by the page's main film, before it is loaded. */
export function expectLead(): void {
  leadUntil = Infinity;
  void pageSettled().then(() => {
    leadUntil = performance.now() + 5000;
    leadTimer = window.setTimeout(nextFilm, 5010);
  });
}

function nextFilm(): void {
  if (current) return;
  const lead = [...queue].find((f) => f.lead);
  if (!lead && performance.now() < leadUntil) return;
  const film = lead ?? [...queue][0];
  if (!film) return;
  if (lead) {
    leadUntil = 0;
    clearTimeout(leadTimer);
  }
  queue.delete(film);
  current = film;
  void film.perform();
}

function leaveStage(film: Film): void {
  queue.delete(film);
  if (current === film) current = null;
  nextFilm();
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface FilmOptions {
  source: () => FilmSource;
  /** Pause between two showings. */
  gapMs: number;
  /** Goes before the other films on the page. */
  lead?: boolean;
  /** Called each time the film starts from the beginning. */
  onStart?: () => void;
}

export class Film {
  readonly lead: boolean;
  /** Should it be running now? Set through play() and pause(). */
  private on = false;
  private light = wantsLite();
  private dead = false;
  private rehearsed = false;
  private fromStart = true;
  private replay = 0;
  private watchdog = 0;
  /** Goes up whenever what is under way must stop. */
  private run = 0;
  private loads = 0;
  private errors = 0;
  private counted = { dropped: 0, total: 0 };

  constructor(
    private video: HTMLVideoElement,
    private options: FilmOptions,
  ) {
    this.lead = !!options.lead;
    video.muted = true;
    video.addEventListener('ended', () => {
      this.errors = 0;
      clearTimeout(this.watchdog);
      this.checkSmooth();
      this.playAgainIn(options.gapMs);
      leaveStage(this);
    });
    video.addEventListener('error', () => this.retry());
    // Browsers pause films in a hidden tab; carry on where it stopped.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && current === this && this.rehearsed && video.paused && !video.ended) void this.perform();
    });
  }

  /** The film has proved that it can play here. */
  get ready(): boolean {
    return !this.dead && this.rehearsed;
  }

  /** It is running or just about to. */
  get busy(): boolean {
    return current === this;
  }

  /** `start`: play as soon as possible, or leave it to the planned replay. */
  async load(start = true): Promise<void> {
    if (this.dead) return;
    const mine = ++this.loads;
    const { full, lite } = this.options.source();
    const url = await getFilm(this.light && lite ? lite : full);
    if (mine !== this.loads) return;
    // Without the small version the one that is there keeps playing.
    if (!url) return start ? this.fail() : undefined;
    this.run++;
    this.still();
    this.rehearsed = false;
    this.fromStart = true;
    this.counted = { dropped: 0, total: 0 };
    this.video.src = url;
    if (this.on && start) this.ask();
  }

  play(fromStart = false): void {
    this.on = true;
    if (fromStart) this.fromStart = true;
    clearTimeout(this.replay);
    this.ask();
  }

  pause(): void {
    this.on = false;
    this.run++;
    clearTimeout(this.replay);
    clearTimeout(this.watchdog);
    this.video.pause();
    leaveStage(this);
  }

  private ask(): void {
    if (this.dead || !this.video.src) return;
    if (current === this) return void this.perform();
    queue.add(this);
    nextFilm();
  }

  /** Runs when this film has the stage. */
  async perform(): Promise<void> {
    const run = ++this.run;
    const { video } = this;
    clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => this.checkStuck(), 12_000);
    try {
      if (!this.rehearsed) {
        const smooth = await this.rehearse();
        if (run !== this.run) return;
        if (!smooth && !this.light && this.options.source().lite) {
          this.light = true;
          rememberWeak();
          return void this.load();
        }
        this.rehearsed = true;
      }
      const restart = this.fromStart || video.ended;
      if (restart) {
        await this.rewind();
        if (run !== this.run) return;
      }
      this.revealOnFirstFrame(run);
      await video.play();
      if (run !== this.run) return;
      this.fromStart = false;
      if (restart) this.options.onStart?.();
    } catch {
      // Refused, for example by battery saver: the still stays.
      if (run === this.run) this.fail();
    }
  }

  // The first moments of a video are the rough ones: the phone has to start its
  // decoder while the page is still busy. So that part is played unseen, behind
  // the still logo, and the visitor only gets to see a film that is running
  // well. It also shows in time whether this phone needs the small version.
  private async rehearse(): Promise<boolean> {
    const { video } = this;
    video.setAttribute('data-rehearse', '');
    try {
      await video.play();
      await wait(400);
      const a = video.getVideoPlaybackQuality?.();
      await wait(500);
      const b = video.getVideoPlaybackQuality?.();
      if (!a || !b || document.hidden) return true;
      const total = b.totalVideoFrames - a.totalVideoFrames;
      return total < 5 || (b.droppedVideoFrames - a.droppedVideoFrames) / total < 0.3;
    } finally {
      video.removeAttribute('data-rehearse');
    }
  }

  private async rewind(): Promise<void> {
    const { video } = this;
    video.pause();
    if (video.currentTime === 0) return;
    const there = new Promise<void>((resolve) => video.addEventListener('seeked', () => resolve(), { once: true }));
    video.currentTime = 0;
    await Promise.race([there, wait(1000)]);
  }

  // The first frame is the still logo, so nothing is seen of the change.
  private revealOnFirstFrame(run: number): void {
    const { video } = this;
    const show = () => {
      if (run !== this.run) return;
      video.setAttribute('data-ready', '');
      video.parentElement?.setAttribute('data-film-ready', '');
    };
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(show);
    else (video as HTMLVideoElement).addEventListener('playing', show, { once: true });
  }

  private playAgainIn(ms: number): void {
    clearTimeout(this.replay);
    this.replay = window.setTimeout(() => this.play(true), ms);
  }

  private still(): void {
    this.video.removeAttribute('data-ready');
    this.video.parentElement?.removeAttribute('data-film-ready');
  }

  private fail(): void {
    this.dead = true;
    this.run++;
    clearTimeout(this.replay);
    clearTimeout(this.watchdog);
    this.still();
    this.video.pause();
    if (this.lead) leadUntil = 0;
    leaveStage(this);
  }

  // A phone that dropped many frames gets the small film from the next showing
  // on. Never in the middle: a story that has started always runs to its end.
  private checkSmooth(): void {
    const q = this.video.getVideoPlaybackQuality?.();
    if (!q || this.light || !this.options.source().lite) return;
    const total = q.totalVideoFrames - this.counted.total;
    const dropped = q.droppedVideoFrames - this.counted.dropped;
    this.counted = { dropped: q.droppedVideoFrames, total: q.totalVideoFrames };
    if (total < 90 || dropped / total < 0.25) return;
    this.light = true;
    rememberWeak();
    void this.load(false);
  }

  // Never leave a frozen picture: it should have ended by now.
  private checkStuck(): void {
    if (current !== this) return;
    if (document.hidden) this.watchdog = window.setTimeout(() => this.checkStuck(), 12_000);
    else this.retry();
  }

  // Cheap phones sometimes lose the video decoder. The still logo comes back and
  // the film starts again a moment later; after several tries the still stays.
  private retry(): void {
    if (this.dead) return;
    this.run++;
    this.still();
    this.video.pause();
    if (++this.errors > 3) return this.fail();
    this.light = true;
    clearTimeout(this.replay);
    clearTimeout(this.watchdog);
    this.replay = window.setTimeout(() => void this.load(), 1000 * this.errors);
    leaveStage(this);
  }
}
