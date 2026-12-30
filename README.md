# discord-music-bot

Bot de muzică pentru Discord (Node.js + `discord.js` + `@discordjs/voice` + `yt-dlp` + `ffmpeg`).

## Cerințe

- [Node.js](https://nodejs.org/) `>= 22.12.0` (vine cu `npm`)
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) în `PATH`
- [ffmpeg](https://ffmpeg.org/) în `PATH`

## Instalare și pornire

```powershell
npm install
pip install -r requirements.txt
```

1. Instalează și `ffmpeg` dacă nu îl ai deja (ex. pe Windows: `winget install -e --id Gyan.FFmpeg`).
2. Creează un fișier `.env` cu tokenul botului:
   ```env
   DISCORD_TOKEN=tokenul_tau_discord
   ```
3. *(Opțional)* Creează `default_playlist.txt` cu linkul playlistului implicit.
4. În Discord Developer Portal, activează **Message Content Intent**.
5. Pornește botul:
   ```powershell
   node index.js
   ```

## Comenzi disponibile

- `!play` — pornește playlistul default
- `!play <piesa / link>` — caută și redă piesa/playlistul sau îl adaugă în coadă
- `!playshuffle` — amestecă și pornește playlistul default
- `!playshuffle <piesa / link>` — adaugă în coadă și amestecă tot înainte de redare
- `!playnow <piesa / link>` — oprește piesa curentă, o redă imediat pe cea cerută, apoi continuă cu coada
- `!skip` — sare peste piesa curentă
- `!pause` — pune pauză
- `!resume` — reia redarea
- `!queue` — arată piesa curentă și următoarele 15 din coadă
- `!stop` — oprește muzica, golește coada și scoate botul din canal
- `!help` — afișează această listă

## Butoane player

Pe butoanele playerului ai și: coadă, prev, play/pause, skip, autoplay, volum, loop (`off` / `track` / `queue`), shuffle și stop.
