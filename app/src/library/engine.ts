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
 * - Every sync starts with GET /api/library/info: it carries the bridge's
 *   fixed device id (newer firmware), which the copy on this device is kept
 *   under (useLibrary moves an address-keyed copy there), and the rev.
 * - A bridge rev lower than the one this copy was based on means the
 *   bridge's store was wiped or replaced. Neither side is overwritten: the
 *   engine stops and the person chooses (resolveWiped).
 */
import type { LibraryClient, PutResult } from "../api/library";
import { TransportError } from "../api/transport";
import type { Library } from "./model";
import type { StoredLibrary } from "../storage/library";
import { emptyStored } from "../storage/library";
import { differingKeys, findItem, ItemKey, itemKeys, mergeStored, rebase, resolve, sameItem } from "./sync";

export type Reach = "unknown" | "ok" | "unreachable" | "unsupported";

export interface Conflict {
  keys: ItemKey[];
  remote: Library;
  remoteRev: number;
}

/** The bridge's store is behind this copy: wiped or replaced. */
export interface Wiped {
  remote: Library;
  remoteRev: number;
  /** The rev this device's copy was based on. */
  localRev: number;
}

export interface EngineState extends StoredLibrary {
  /** The bridge's fixed id this copy is kept under; null for an address-keyed copy. */
  device: string | null;
  wiped: Wiped | null;
  loaded: boolean;
  busy: boolean;
  reach: Reach;
  error: string | null;
  /** The bridge refused the document (400/413): not retried until the next edit. */
  refused: string | null;
  conflict: Conflict | null;
  /** The most the bridge stores (bytes), from GET /api/library/info; null until known. */
  maxBytes: number | null;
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
  state: EngineState = {
    ...emptyStored(),
    device: null,
    wiped: null,
    loaded: false,
    busy: false,
    reach: "unknown",
    error: null,
    refused: null,
    conflict: null,
    maxBytes: null,
  };
  /**
   * Called when the bridge reports a device id other than the one this copy
   * is kept under. It should read the copy stored for that device and call
   * adoptDevice with it (and move where edits are stored).
   */
  onDevice: ((device: string, previous: StoredLibrary & { device: string | null }) => Promise<void>) | null = null;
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
  load(stored: StoredLibrary, client: ClientLike, device: string | null = null) {
    this.generation++;
    this.client = client;
    this.lastAttempt = 0;
    this.state = { ...stored, device, wiped: null, loaded: true, busy: false, reach: "unknown", error: null, refused: null, conflict: null, maxBytes: this.state.maxBytes };
    this.listeners.forEach((l) => l());
  }

  setDeviceHandler(h: LibraryEngine["onDevice"]) {
    this.onDevice = h;
  }

  /** The stored part of the state (what persist gets). */
  stored(): StoredLibrary {
    const { local, base, baseRev, touched, syncedAt } = this.state;
    return { local, base, baseRev, touched, syncedAt };
  }

  /**
   * Switches to the copy kept for `device` (`atDevice`, null if none). From
   * an address-keyed copy it is a migration: unsaved edits here are carried
   * over (mergeStored). From another device's copy (a different bridge at
   * this address) the other copy is simply left. Returns the new stored state.
   */
  adoptDevice(device: string, atDevice: StoredLibrary | null): StoredLibrary {
    const current = this.stored();
    const next = this.state.device === null ? mergeStored(current, atDevice) : (atDevice ?? emptyStored());
    const switched = next !== current;
    this.set({ ...next, device, ...(switched ? { conflict: null, wiped: null, refused: null } : {}) }, true);
    return next;
  }

  /** Where edits are stored on the device (per bridge). */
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

  /**
   * Applies an edit to the local copy. `keys`: the items it changes; any
   * other item that differs afterwards (a cue inside a show, say) is added.
   */
  mutate(keys: ItemKey[], fn: (lib: Library) => Library) {
    const before = this.state.local;
    const local = fn(before);
    const touched = [...new Set([...this.state.touched, ...keys, ...differingKeys(before, local)])];
    this.editedAt = this.now();
    this.set({ local, touched, refused: null }, true);
  }

  /** Called every second or so: saves or checks when it is time. */
  tick() {
    const s = this.state;
    if (!s.loaded || s.busy || s.conflict || s.wiped) return;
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
    if (this.state.busy || this.state.conflict || this.state.wiped || !this.state.loaded) return;
    const gen = this.generation;
    this.lastAttempt = this.now();
    this.set({ busy: true });
    try {
      const info = await this.client.info();
      if (gen !== this.generation) return;
      if (info.maxBytes !== null && info.maxBytes !== this.state.maxBytes) this.set({ maxBytes: info.maxBytes });
      if (info.device && info.device !== this.state.device) {
        if (this.onDevice) await this.onDevice(info.device, { ...this.stored(), device: this.state.device });
        else this.set({ device: info.device });
        if (gen !== this.generation) return;
      }
      if (this.pending) await this.push(gen);
      else await this.pull(gen, info.rev);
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

  private async pull(gen: number, infoRev: number) {
    if (this.state.baseRev !== null && infoRev === this.state.baseRev) {
      this.set({ syncedAt: this.now() }, true);
      return;
    }
    const { lib, rev } = await this.client.get();
    if (gen !== this.generation) return;
    if (this.checkWiped(lib, rev)) return;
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
    if (this.checkWiped(remote, rev)) return false;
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

  /**
   * The bridge is at a lower rev than this copy was based on: its store was
   * wiped or replaced. Stops for the person to choose, unless there is
   * nothing on this side to lose (empty, or the same as the bridge's).
   */
  private checkWiped(remote: Library, rev: number): boolean {
    const s = this.state;
    if (s.baseRev === null || rev >= s.baseRev) return false;
    const nothingHere = itemKeys(s.local).length === 0 || (s.touched.length === 0 && differingKeys(s.local, remote).length === 0);
    if (nothingHere) {
      this.set({ local: remote, base: remote, baseRev: rev, touched: [], syncedAt: this.now() }, true);
      return true;
    }
    this.set({ wiped: { remote, remoteRev: rev, localRev: s.baseRev } });
    return true;
  }

  /**
   * After a wipe: "mine" puts this device's copy on the bridge (every item
   * that differs from the bridge's is saved); "theirs" takes the bridge's
   * document and drops this copy.
   */
  resolveWiped(choice: "mine" | "theirs") {
    const w = this.state.wiped;
    if (!w) return;
    if (choice === "theirs") {
      this.set({ local: w.remote, base: w.remote, baseRev: w.remoteRev, touched: [], wiped: null, syncedAt: this.now() }, true);
    } else {
      const touched = differingKeys(this.state.local, w.remote);
      this.set({ base: w.remote, baseRev: w.remoteRev, touched, wiped: null }, true);
    }
    this.editedAt = 0;
    void this.sync();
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
