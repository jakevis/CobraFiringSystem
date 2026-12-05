/**
 * The library sync engine, independent of React so it can be tested with a
 * fake bridge (npm test).
 *
 * - Every edit changes the local copy at once and is saved on the device.
 * - Shortly after, the local copy is sent to the bridge with the rev it was
 *   based on. With the bridge out of reach the copy stays "not saved to the
 *   bridge" and is sent again later.
 * - 409 (someone else saved first): fetch the bridge's copy and rebase
 *   (sync.ts). If nothing being changed here was changed there too, save
 *   again at once; otherwise stop and let the person choose.
 * - With nothing to send, the bridge's rev is checked now and then, and a
 *   newer document is fetched, so changes made elsewhere show up.
 */
import type { LibraryClient, PutResult } from "../api/library";
import { TransportError } from "../api/transport";
import type { Library } from "./model";
import type { StoredLibrary } from "../storage/library";
import { emptyStored } from "../storage/library";
import { findItem, ItemKey, rebase, resolve, sameItem } from "./sync";

export type Reach = "unknown" | "ok" | "unreachable" | "unsupported";

export interface Conflict {
  keys: ItemKey[];
  remote: Library;
  remoteRev: number;
}

export interface EngineState extends StoredLibrary {
  loaded: boolean;
  busy: boolean;
  reach: Reach;
  error: string | null;
  /** The bridge refused the document (400/413): not retried until the next edit. */
  refused: string | null;
  conflict: Conflict | null;
}

export type ClientLike = Pick<LibraryClient, "get" | "put" | "info">;

/** Wait after an edit before saving (typing). */
export const SAVE_DELAY_MS = 700;
/** Retry with the bridge out of reach. */
export const RETRY_MS = 5000;
/** How often the bridge's rev is checked when there is nothing to send. */
export const CHECK_MS = 5000;
/** Firmware without the library store: check again rarely. */
export const UNSUPPORTED_RETRY_MS = 30000;

export class LibraryEngine {
  state: EngineState = { ...emptyStored(), loaded: false, busy: false, reach: "unknown", error: null, refused: null, conflict: null };
  private listeners = new Set<() => void>();
  private editedAt = 0;
  private lastAttempt = 0;
  private generation = 0;

  constructor(
    private client: ClientLike,
    private persist: (s: StoredLibrary) => void,
    private now: () => number = () => Date.now(),
  ) {}

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  getState = () => this.state;

  private set(patch: Partial<EngineState>, store = false) {
    this.state = { ...this.state, ...patch };
    if (store) {
      const { local, base, baseRev, touched, syncedAt } = this.state;
      this.persist({ local, base, baseRev, touched, syncedAt });
    }
    this.listeners.forEach((l) => l());
  }

  /** Starts over with what the device had stored (new bridge address). */
  load(stored: StoredLibrary, client: ClientLike) {
    this.generation++;
    this.client = client;
    this.lastAttempt = 0;
    this.state = { ...stored, loaded: true, busy: false, reach: "unknown", error: null, refused: null, conflict: null };
    this.listeners.forEach((l) => l());
  }

  /** Where edits are stored on the device (per bridge address). */
  setPersist(persist: (s: StoredLibrary) => void) {
    this.persist = persist;
  }

  /** Same bridge, another route to it (fallback IP). */
  setClient(client: ClientLike) {
    this.client = client;
  }

  get pending() {
    return this.state.touched.length > 0;
  }

  /** Applies an edit to the local copy. `keys`: the items it changes. */
  mutate(keys: ItemKey[], fn: (lib: Library) => Library) {
    const local = fn(this.state.local);
    const touched = [...new Set([...this.state.touched, ...keys])];
    this.editedAt = this.now();
    this.set({ local, touched, refused: null }, true);
  }

  /** Called every second or so: saves or checks when it is time. */
  tick() {
    const s = this.state;
    if (!s.loaded || s.busy || s.conflict) return;
    const now = this.now();
    const since = now - this.lastAttempt;
    const wait = s.reach === "unsupported" ? UNSUPPORTED_RETRY_MS : s.reach === "unreachable" ? RETRY_MS : 0;
    if (this.pending) {
      if (s.refused) return;
      if (now - this.editedAt < SAVE_DELAY_MS) return;
      if (since < wait) return;
      void this.sync();
    } else if (since >= Math.max(CHECK_MS, wait)) {
      void this.sync();
    }
  }

  /** Saves (or fetches) now. */
  async sync(): Promise<void> {
    if (this.state.busy || this.state.conflict || !this.state.loaded) return;
    const gen = this.generation;
    this.lastAttempt = this.now();
    this.set({ busy: true });
    try {
      if (this.pending) await this.push(gen);
      else await this.pull(gen);
      if (gen === this.generation) this.set({ reach: "ok", error: null });
    } catch (e) {
      if (gen !== this.generation) return;
      if (e instanceof TransportError && e.kind === "not_supported") {
        this.set({ reach: "unsupported", error: "This bridge firmware has no library store yet." });
      } else {
        this.set({ reach: "unreachable", error: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      if (gen === this.generation) this.set({ busy: false });
    }
  }

  private async pull(gen: number) {
    const s = this.state;
    if (s.baseRev !== null) {
      const info = await this.client.info();
      if (gen !== this.generation) return;
      if (info.rev === this.state.baseRev) {
        this.set({ syncedAt: this.now() }, true);
        return;
      }
    }
    const { lib, rev } = await this.client.get();
    if (gen !== this.generation) return;
    if (this.pending) return; // edited meanwhile: the next save rebases
    this.set({ local: lib, base: lib, baseRev: rev, syncedAt: this.now() }, true);
  }

  private async push(gen: number) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (this.state.baseRev === null) {
        // Never talked to this store: rebase onto whatever it has.
        if (!(await this.fetchAndRebase(gen))) return;
        continue;
      }
      const sending = this.state.local;
      const sentTouched = this.state.touched;
      const res: PutResult = await this.client.put(sending, this.state.baseRev);
      if (gen !== this.generation) return;
      if (res.kind === "ok") {
        // Keys edited again while the request was out stay pending.
        const touched = this.state.touched.filter(
          (k) => !sentTouched.includes(k) || !sameItem(findItem(this.state.local, k), findItem(sending, k)),
        );
        this.set({ base: sending, baseRev: res.rev, touched, syncedAt: this.now() }, true);
        return;
      }
      if (res.kind === "refused") {
        this.set({ refused: res.error });
        return;
      }
      if (!(await this.fetchAndRebase(gen))) return;
    }
  }

  /** Fetches the bridge's copy and rebases on it. False when it stopped (conflict). */
  private async fetchAndRebase(gen: number): Promise<boolean> {
    const { lib: remote, rev } = await this.client.get();
    if (gen !== this.generation) return false;
    const s = this.state;
    const r = rebase(s.base, s.local, remote, s.touched);
    if (r.conflicts.length) {
      this.set({ conflict: { keys: r.conflicts, remote, remoteRev: rev } });
      return false;
    }
    // Keys whose local version now equals the bridge's need no saving.
    const touched = s.touched.filter((k) => !sameItem(findItem(r.merged, k), findItem(remote, k)));
    this.set({ local: r.merged, base: remote, baseRev: rev, touched }, true);
    return touched.length > 0;
  }

  /** The person chose: keep mine, or take the bridge's (newer) version of the items in conflict. */
  resolveConflict(choice: "mine" | "theirs") {
    const c = this.state.conflict;
    if (!c) return;
    const s = this.state;
    const r = rebase(s.base, s.local, c.remote, s.touched);
    const local = resolve(r.merged, s.local, r.conflicts, choice);
    const touched = s.touched.filter((k) => !sameItem(findItem(local, k), findItem(c.remote, k)));
    this.set({ local, base: c.remote, baseRev: c.remoteRev, touched, conflict: null }, true);
    this.editedAt = 0;
    void this.sync();
  }
}
