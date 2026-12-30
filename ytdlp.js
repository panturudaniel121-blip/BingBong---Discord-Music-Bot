const { spawn } = require("child_process");
const { pickThumbnail } = require("./format");
const { MAX_PLAYLIST_ITEMS, MAX_MIX_ITEMS } = require("./config");

const PAGE_URL_REGEX = /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be|soundcloud\.com)\//i;

function runYtDlpJson(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn("yt-dlp", args, { windowsHide: true });
    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    proc.on("error", reject);

    proc.on("close", (code) => {
      if (code !== 0 && !stdout.trim()) {
        return reject(new Error(stderr.trim() || `yt-dlp exit code ${code}`));
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (err) {
        reject(new Error(stderr.trim() || err.message));
      }
    });
  });
}

function getPlaylistInfo(query) {
  if (!/^https?:\/\//i.test(query)) return null;
  try {
    const parsed = new URL(query);
    const listId = parsed.searchParams.get("list");
    if (listId) {
      const isYouTube = /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(parsed.hostname);
      const isMix = /^RD/i.test(listId);
      const target =
        isYouTube && !isMix
          ? `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`
          : query;
      return { target, isMix };
    }
    if (parsed.pathname.includes("/playlist") || parsed.pathname.includes("/sets/")) {
      return { target: query, isMix: false };
    }
  } catch {
    return null;
  }
  return null;
}

function isValidPlaylistEntry(entry) {
  if (!entry) return false;
  const hasLocator =
    Boolean(entry.id) ||
    Boolean(entry.webpage_url) ||
    (typeof entry.url === "string" && entry.url.startsWith("http"));
  if (!hasLocator) return false;
  const title = String(entry.title || "").trim().toLowerCase();
  if (!title || title === "[deleted video]" || title === "[private video]") return false;
  if (entry.availability === "private" || entry.availability === "needs_auth") return false;
  return true;
}

function extractExpireMs(streamUrl) {
  try {
    const expire = Number(new URL(streamUrl).searchParams.get("expire"));
    if (Number.isFinite(expire) && expire > 0) {
      const ms = expire * 1000;
      if (ms > Date.now()) return ms;
    }
  } catch {}
  return Date.now() + 2 * 60 * 60 * 1000;
}

function extractStreamDetails(entry) {
  let candidate = entry;
  if (Array.isArray(entry.requested_formats) && entry.requested_formats.length > 0) {
    candidate =
      entry.requested_formats.find((f) => f.vcodec === "none" && f.acodec !== "none" && f.url) ||
      entry.requested_formats.find((f) => f.acodec !== "none" && f.url) ||
      entry;
  }
  const url = typeof candidate?.url === "string" ? candidate.url : null;
  if (!url || !/^https?:\/\//i.test(url) || PAGE_URL_REGEX.test(url)) {
    return {
      streamUrl: null,
      httpHeaders: null,
      streamExpiresAt: 0,
      isHls: false,
    };
  }
  const protocol = String(candidate.protocol || entry.protocol || "").toLowerCase();
  const isHls =
    protocol === "m3u8" ||
    protocol === "m3u8_native" ||
    /\.m3u8(\?|$)/i.test(url);
  return {
    streamUrl: url,
    httpHeaders: candidate.http_headers || entry.http_headers || null,
    streamExpiresAt: extractExpireMs(url),
    isHls,
  };
}

function buildTrack(entry, fallbackUrl, requesterId, includeStream = true) {
  const resolvedUrl =
    entry.webpage_url ||
    (typeof entry.url === "string" && entry.url.startsWith("http")
      ? entry.url
      : entry.id
        ? `https://www.youtube.com/watch?v=${entry.id}`
        : fallbackUrl);
  const stream = includeStream
    ? extractStreamDetails(entry)
    : { streamUrl: null, httpHeaders: null, streamExpiresAt: 0, isHls: false };
  return {
    id: entry.id || null,
    title: entry.title || "Unknown track",
    artist: entry.artist || entry.uploader || entry.channel || "Unknown",
    channelUrl: entry.channel_url || entry.uploader_url || null,
    duration: typeof entry.duration === "number" ? Math.round(entry.duration) : 0,
    isLive: Boolean(entry.is_live || entry.live_status === "is_live"),
    thumbnail: pickThumbnail(entry),
    url: resolvedUrl,
    requesterId,
    ...stream,
  };
}

async function getTrackInfo(query, requesterId) {
  const isUrl = /^https?:\/\//i.test(query);
  const target = isUrl ? query : `ytsearch1:${query}`;
  const args = [
    "-f",
    "bestaudio/best",
    "--dump-single-json",
    "--no-playlist",
    "--no-check-formats",
    "--socket-timeout",
    "10",
    "--quiet",
    "--no-warnings",
    "--skip-download",
    "--",
    target,
  ];

  const data = await runYtDlpJson(args);
  const entry = Array.isArray(data.entries) ? data.entries.find(Boolean) : data;
  if (!entry) return null;
  return buildTrack(entry, target, requesterId, true);
}

async function getPlaylistTracks(playlistInfo, requesterId) {
  const limit = playlistInfo.isMix ? MAX_MIX_ITEMS : MAX_PLAYLIST_ITEMS;
  const args = [
    "--dump-single-json",
    "--yes-playlist",
    "--flat-playlist",
    "--ignore-errors",
    "--playlist-end",
    String(limit),
    "--socket-timeout",
    "10",
    "--quiet",
    "--no-warnings",
    "--skip-download",
    "--",
    playlistInfo.target,
  ];

  const data = await runYtDlpJson(args);
  const rawEntries = Array.isArray(data.entries) ? data.entries : [data];
  const tracks = rawEntries
    .filter(isValidPlaylistEntry)
    .map((entry) => buildTrack(entry, playlistInfo.target, requesterId, false));

  return {
    tracks,
    playlistTitle: data._type === "playlist" ? data.title || null : null,
  };
}

async function getTracks(query, requesterId) {
  const playlistInfo = getPlaylistInfo(query);
  if (playlistInfo) {
    return getPlaylistTracks(playlistInfo, requesterId);
  }
  const track = await getTrackInfo(query, requesterId);
  return {
    tracks: track ? [track] : [],
    playlistTitle: null,
  };
}

async function getAutoplayTrack(seedTrack, playedIds, requesterId) {
  const isYoutubeId = typeof seedTrack.id === "string" && /^[a-zA-Z0-9_-]{11}$/.test(seedTrack.id);
  const target = isYoutubeId
    ? `https://www.youtube.com/watch?v=${seedTrack.id}&list=RD${seedTrack.id}`
    : `ytsearch5:${seedTrack.artist} ${seedTrack.title}`;
  const args = [
    "--dump-single-json",
    "--flat-playlist",
    "--playlist-end",
    "8",
    "--socket-timeout",
    "10",
    "--quiet",
    "--no-warnings",
    "--skip-download",
    "--",
    target,
  ];

  try {
    const data = await runYtDlpJson(args);
    const entries = Array.isArray(data.entries) ? data.entries.filter(Boolean) : [];
    const candidate = entries.find((entry) => entry.id && !playedIds.has(entry.id));
    if (!candidate) return null;
    const url = `https://www.youtube.com/watch?v=${candidate.id}`;
    return await getTrackInfo(url, requesterId).catch(() => null);
  } catch {
    return null;
  }
}

module.exports = {
  getTrackInfo,
  getTracks,
  getAutoplayTrack,
};