import type { Album, Artist, Track } from "./musicApi";
import { mergeListeningArchives, statsFor, unpackListeningArchive, withRecordedStats, type ListeningArchive } from "./listeningHistory.ts";
import { trackTitleArtistKey } from "./catalog.ts";

export type PlaylistCoverFit = "cover" | "contain" | "scale-down";

export interface Playlist {
  id: string;
  name: string;
  tracks: Track[];
  coverUrl?: string;
  coverFit?: PlaylistCoverFit;
  isPublic?: boolean;
  folder?: string;
  createdAt?: string;
  modifiedAt?: string;
}

export interface ThemeSettings {
  theme: "dark" | "bright" | "noir";
  corners: "rounded" | "soft";
  bgColor: string;
  bgImage: string;
}

export interface ListeningStats {
  totalSeconds: number;
  tracks: Record<string, { track: Track; seconds: number; count: number }>;
  artists: Record<string, { name: string; thumbnail: string; seconds: number; count: number }>;
}

export interface Library {
  favorites: Track[];
  listenLater?: ListenLaterEntry[];
  playlists: Playlist[];
  savedAlbums?: Album[];
  deletedPlaylists?: Playlist[];
  followedArtists: Artist[];
  themeSettings: ThemeSettings;
  accumulatedStats: ListeningStats;
  listeningArchive?: ListeningArchive;
}

export interface ListenLaterEntry {
  id: string;
  savedAt: string;
  track: Track;
}

function createTrackIndex() {
  const ids = new Set<string>();
  const recordings = new Map<string, Set<number>>();
  const add = (track: Track) => {
    const id = track.id.replace(/^yt-([\w-]{11})$/, "$1");
    if (id) ids.add(id);
    if (!track.title || !track.artist || !Number.isFinite(track.duration) || track.duration <= 0) return;
    const key = trackTitleArtistKey(track);
    const durations = recordings.get(key) ?? new Set<number>();
    durations.add(Math.round(track.duration));
    recordings.set(key, durations);
  };
  const has = (track: Track) => {
    if (ids.has(track.id.replace(/^yt-([\w-]{11})$/, "$1"))) return true;
    if (!track.title || !track.artist || !Number.isFinite(track.duration) || track.duration <= 0) return false;
    const durations = recordings.get(trackTitleArtistKey(track));
    const duration = Math.round(track.duration);
    return Boolean(durations && [-2, -1, 0, 1, 2].some(offset => durations.has(duration + offset)));
  };
  return { add, has };
}

export function indexLibraryTracks(tracks: Iterable<Track>) {
  const index = createTrackIndex();
  for (const track of tracks) index.add(track);
  return index.has;
}

export function pruneListenLater(entries: ListenLaterEntry[], isInLibrary: (track: Track) => boolean) {
  if (!entries.length) return entries;
  const seen = createTrackIndex();
  const eligible = entries.filter(({ track }) => {
    if (isInLibrary(track) || seen.has(track)) return false;
    seen.add(track);
    return true;
  });
  return eligible.length === entries.length ? entries : eligible;
}

export function equalLibraryData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length
      && a.every((value, index) => equalLibraryData(value, b[index]));
  }
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every(key => equalLibraryData(left[key], right[key]));
}

function mergeList<T extends { id: string }>(
  base: T[], local: T[], remote: T[], mergeItem: (previous: T | undefined, local: T, remote: T) => T,
): T[] {
  const baseItems = new Map(base.map(item => [item.id, item]));
  const localItems = new Map(local.map(item => [item.id, item]));
  const remoteItems = new Map(remote.map(item => [item.id, item]));
  const localOrder = local.filter(item => baseItems.has(item.id)).map(item => item.id);
  const baseOrder = base.filter(item => localItems.has(item.id)).map(item => item.id);
  const preferLocalOrder = base.length > 0 && !equalLibraryData(localOrder, baseOrder);
  const ordered = preferLocalOrder ? [...local, ...remote] : [...remote, ...local];
  const merged = new Map<string, T>();

  for (const { id } of ordered) {
    const previous = baseItems.get(id);
    const here = localItems.get(id);
    const there = remoteItems.get(id);
    if (previous && (!here || !there)) continue;
    const item = here && there ? mergeItem(previous, here, there) : here ?? there;
    if (item) merged.set(id, item);
  }
  return [...merged.values()];
}

function pick<T>(base: T | undefined, local: T, remote: T): T {
  return base !== undefined && !equalLibraryData(base, local) ? local : remote;
}

function mergeRecords<T extends { seconds: number; count: number }>(
  base: Record<string, T>, local: Record<string, T>, remote: Record<string, T>,
): Record<string, T> {
  return Object.fromEntries([...new Set([...Object.keys(remote), ...Object.keys(local)])].flatMap(key => {
    const before = Object.hasOwn(base, key) ? base[key] : undefined;
    const here = Object.hasOwn(local, key) ? local[key] : undefined;
    const there = Object.hasOwn(remote, key) ? remote[key] : undefined;
    if (before && (!here || !there)) return [];
    if (!here) return there ? [[key, there]] : [];
    if (!there) return [[key, here]];
    const seconds = before ? there.seconds + here.seconds - before.seconds : Math.max(here.seconds, there.seconds);
    const count = before ? there.count + here.count - before.count : Math.max(here.count, there.count);
    return [[key, { ...there, seconds: Math.max(0, seconds), count: Math.max(0, count) }]];
  }));
}

export function mergeListeningStats(base: ListeningStats | undefined, local: ListeningStats, remote: ListeningStats): ListeningStats {
  return {
    totalSeconds: Math.max(0, base
      ? remote.totalSeconds + local.totalSeconds - base.totalSeconds
      : Math.max(remote.totalSeconds, local.totalSeconds)),
    tracks: mergeRecords(base?.tracks ?? {}, local.tracks ?? {}, remote.tracks ?? {}),
    artists: mergeRecords(base?.artists ?? {}, local.artists ?? {}, remote.artists ?? {}),
  };
}

function adjustListeningStats(left: ListeningStats, right: ListeningStats, direction: 1 | -1): ListeningStats {
  const adjust = (a: number, b: number) => Math.max(0, Math.round((a + direction * b) * 1000) / 1000);
  function adjustRecords<T extends { seconds: number; count: number }>(a: Record<string, T>, b: Record<string, T>): Record<string, T> {
    return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key => {
      const first = Object.hasOwn(a, key) ? a[key] : undefined;
      const second = Object.hasOwn(b, key) ? b[key] : undefined;
      const seconds = adjust(first?.seconds ?? 0, second?.seconds ?? 0);
      const count = adjust(first?.count ?? 0, second?.count ?? 0);
      return seconds || count ? [[key, { ...(first ?? second!), seconds, count }]] : [];
    }));
  }
  return {
    totalSeconds: adjust(left.totalSeconds, right.totalSeconds),
    tracks: adjustRecords(left.tracks, right.tracks),
    artists: adjustRecords(left.artists, right.artists),
  };
}

function mergeArchiveStats(base: Partial<Library>, local: Library, remote: Partial<Library>, archive?: ListeningArchive): ListeningStats {
  const localClear = local.listeningArchive?.clearedAt ?? 0;
  const remoteClear = remote.listeningArchive?.clearedAt ?? 0;
  const previous = (base.listeningArchive?.clearedAt ?? 0) === localClear ? base.accumulatedStats : undefined;
  if (!archive || !remote.accumulatedStats) {
    return remote.accumulatedStats
      ? mergeListeningStats(previous, local.accumulatedStats, remote.accumulatedStats)
      : local.accumulatedStats;
  }

  const recorded = statsFor(unpackListeningArchive(archive));
  if (localClear === remoteClear && (!local.listeningArchive || !remote.listeningArchive)) {
    return withRecordedStats(mergeListeningStats(previous, local.accumulatedStats, remote.accumulatedStats), recorded);
  }

  const residual = (totals: ListeningStats, source?: ListeningArchive) =>
    source ? adjustListeningStats(totals, statsFor(unpackListeningArchive(source)), -1) : totals;
  const here = residual(local.accumulatedStats, local.listeningArchive);
  const there = residual(remote.accumulatedStats, remote.listeningArchive);
  const undated = localClear > remoteClear ? here : remoteClear > localClear ? there
    : mergeListeningStats(previous && residual(previous, base.listeningArchive), here, there);
  return adjustListeningStats(undated, recorded, 1);
}

export function mergeLibrary(base: Partial<Library>, local: Library, remote: Partial<Library>): Library {
  const mergeEntry = <T,>(previous: T | undefined, here: T, there: T) => pick(previous, here, there);
  const listeningArchive = local.listeningArchive && remote.listeningArchive
    ? mergeListeningArchives(local.listeningArchive, remote.listeningArchive)
    : local.listeningArchive ?? remote.listeningArchive;
  const merged: Library = {
    savedAlbums: remote.savedAlbums ? mergeList(base.savedAlbums ?? [], local.savedAlbums ?? [], remote.savedAlbums, mergeEntry) : local.savedAlbums,
    deletedPlaylists: remote.deletedPlaylists ? mergeList(base.deletedPlaylists ?? [], local.deletedPlaylists ?? [], remote.deletedPlaylists, mergeEntry) : local.deletedPlaylists,
    favorites: remote.favorites ? mergeList(base.favorites ?? [], local.favorites, remote.favorites, mergeEntry) : local.favorites,
    listenLater: remote.listenLater
      ? mergeList(base.listenLater ?? [], local.listenLater ?? [], remote.listenLater, mergeEntry) : local.listenLater,
    followedArtists: remote.followedArtists ? mergeList(base.followedArtists ?? [], local.followedArtists, remote.followedArtists, mergeEntry) : local.followedArtists,
    playlists: remote.playlists ? mergeList(base.playlists ?? [], local.playlists, remote.playlists, (before, here, there) => ({
      ...there,
      name: pick(before?.name, here.name, there.name),
      coverUrl: before ? pick(before.coverUrl ?? "", here.coverUrl ?? "", there.coverUrl ?? "") : there.coverUrl ?? here.coverUrl,
      coverFit: before ? pick(before.coverFit ?? "contain", here.coverFit ?? "contain", there.coverFit) : there.coverFit ?? here.coverFit,
      folder: before ? pick(before.folder ?? "", here.folder ?? "", there.folder ?? "") : there.folder ?? here.folder,
      isPublic: before ? pick(!!before.isPublic, !!here.isPublic, !!there.isPublic) : there.isPublic,
      createdAt: there.createdAt ?? here.createdAt,
      modifiedAt: [here.modifiedAt, there.modifiedAt].filter(Boolean).sort().at(-1),
      tracks: mergeList(before?.tracks ?? [], here.tracks, there.tracks, mergeEntry),
    })) : local.playlists,
    themeSettings: remote.themeSettings ? pick(base.themeSettings, local.themeSettings, remote.themeSettings) : local.themeSettings,
    listeningArchive,
    accumulatedStats: mergeArchiveStats(base, local, remote, listeningArchive),
  };
  if (merged.listenLater?.length) {
    merged.listenLater = pruneListenLater(merged.listenLater,
      indexLibraryTracks([...merged.favorites, ...merged.playlists.flatMap(playlist => playlist.tracks)]));
  }
  return merged;
}
