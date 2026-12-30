const fs = require("fs");
const path = require("path");

const TOKEN = process.env.DISCORD_TOKEN;

if (!TOKEN) {
  console.error("Lipseste DISCORD_TOKEN in fisierul .env");
  process.exit(1);
}

const DEFAULT_PLAYLIST_FILE = path.join(__dirname, "default_playlist.txt");

function loadDefaultPlaylistUrl() {
  try {
    return fs.readFileSync(DEFAULT_PLAYLIST_FILE, "utf8").replace(/^\uFEFF/, "").trim();
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error("Nu am putut citi default_playlist.txt:", err.message);
    }
    return "";
  }
}

module.exports = {
  TOKEN,
  PREFIX: "!",
  DEFAULT_PLAYLIST_URL: loadDefaultPlaylistUrl(),
  DEFAULT_VOLUME: 100,
  MIN_VOLUME: 0,
  MAX_VOLUME: 200,
  VOLUME_STEP: 10,
  MAX_HISTORY: 50,
  MAX_PLAYLIST_ITEMS: 2000,
  MAX_MIX_ITEMS: 50,
  PANEL_COLOR: 0x8c5a13,
  NOTICE_COLOR: 0x3498db,
};