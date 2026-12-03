import type { ListeningStats } from "./librarySync";
import type { Track } from "./musicApi";

export interface ListeningEntry {
  id: string;
  at: number;
  track: Track;
  seconds: number;
  completed: boolean;
}

export const LISTENING_HISTORY_KEY = "ibrastream_listening_events";
export const LISTENING_STATS_KEY = "ibrastream_accumulated_stats";

export function withRecordedStats(saved: ListeningStats, recorded: ListeningStats): ListeningStats {
  function preserveTotals<T extends { seconds: number; count: number }>(
    totals: Record<string, T>, events: Record<string, T>,
  ): Record<string, T> {
    const merged = Object.assign(Object.create(null), totals) as Record<string, T>;
    for (const [key, event] of Object.entries(events)) {
      const total = merged[key];
      merged[key] = {
        ...(total ?? event),
        seconds: Math.max(total?.seconds ?? 0, event.seconds),
        count: Math.max(total?.count ?? 0, event.count),
      };
    }
    return merged;
  }
  return {
    totalSeconds: Math.max(saved.totalSeconds, recorded.totalSeconds),
    tracks: preserveTotals(saved.tracks, recorded.tracks),
    artists: preserveTotals(saved.artists, recorded.artists),
  };
}

export function statsFor(entries: ListeningEntry[]): ListeningStats {
  const stats: ListeningStats = { totalSeconds: 0, tracks: Object.create(null), artists: Object.create(null) };
  for (const entry of entries) {
    const track = entry.track;
    const artist = track.artist || "Unknown Artist";
    const trackStats = stats.tracks[track.id] ??= { track, seconds: 0, count: 0 };
    const artistStats = stats.artists[artist] ??= { name: artist, thumbnail: track.thumbnail, seconds: 0, count: 0 };
    stats.totalSeconds += entry.seconds;
    trackStats.seconds += entry.seconds;
    artistStats.seconds += entry.seconds;
    if (entry.completed) {
      trackStats.count++;
      artistStats.count++;
    }
  }
  return stats;
}

export function localDate(value: Date): string {
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, "0"), String(value.getDate()).padStart(2, "0")].join("-");
}

export interface ListeningArchive {
  clearedAt: number;
  tracks: Record<string, Track>;
  events: [id: string, at: number, trackId: string, seconds: number, completed: 0 | 1][];
}

export function packListeningArchive(entries: ListeningEntry[], clearedAt: number): ListeningArchive {
  return {
    clearedAt,
    tracks: Object.fromEntries(entries.map(({ track }) => [track.id, track])),
    events: entries.map(({ id, at, track, seconds, completed }) => [id, at, track.id, seconds, completed ? 1 : 0]),
  };
}

export function unpackListeningArchive(archive: ListeningArchive): ListeningEntry[] {
  return archive.events.flatMap(([id, at, trackId, seconds, completed]) => {
    const track = Object.hasOwn(archive.tracks, trackId) ? archive.tracks[trackId] : undefined;
    return track && at > archive.clearedAt ? [{ id, at, track, seconds, completed: Boolean(completed) }] : [];
  });
}

export function mergeListeningArchives(local: ListeningArchive, remote: ListeningArchive): ListeningArchive {
  const clearedAt = Math.max(local.clearedAt, remote.clearedAt);
  const events = new Map<string, ListeningArchive["events"][number]>();
  for (const archive of [local, remote]) {
    for (const event of archive.events) {
      if (event[1] <= clearedAt) continue;
      const previous = events.get(event[0]);
      if (!previous || event[3] > previous[3] || (event[3] === previous[3] && event[4] > previous[4])) {
        events.set(event[0], event);
      }
    }
  }
  const ordered = [...events.values()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  const tracks = { ...local.tracks, ...remote.tracks };
  return {
    clearedAt,
    events: ordered,
    tracks: Object.fromEntries([...new Set(ordered.map(event => event[2]))].map(id => [id, tracks[id]])),
  };
}
