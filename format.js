function escapeLinkText(text) {
  return String(text || "")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/\r?\n/g, " ");
}

function escapeLinkUrl(url) {
  return String(url || "")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatTotalDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total === 0) return "0s";
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  return `${s}s`;
}

function pickThumbnail(entry) {
  if (typeof entry.thumbnail === "string" && /^https?:\/\//i.test(entry.thumbnail)) {
    return entry.thumbnail;
  }
  if (Array.isArray(entry.thumbnails)) {
    for (let i = entry.thumbnails.length - 1; i >= 0; i--) {
      const url = entry.thumbnails[i]?.url;
      if (typeof url === "string" && /^https?:\/\//i.test(url)) {
        return url;
      }
    }
  }
  if (typeof entry.id === "string" && /^[a-zA-Z0-9_-]{11}$/.test(entry.id)) {
    return `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`;
  }
  return null;
}

module.exports = {
  escapeLinkText,
  escapeLinkUrl,
  formatDuration,
  formatTotalDuration,
  pickThumbnail,
};