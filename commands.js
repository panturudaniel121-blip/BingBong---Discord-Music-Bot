const { MessageFlags } = require("discord.js");
const { AudioPlayerStatus } = require("@discordjs/voice");
const { getTracks } = require("./ytdlp");
const {
  getState,
  setNextReason,
  ensureConnection,
  playNext,
  prefetchNext,
  cleanupGuild,
  stopAndDisable,
} = require("./player");
const { buildNoticeContainer, updatePanel } = require("./panel");
const { PREFIX, DEFAULT_PLAYLIST_URL } = require("./config");

function shuffleArray(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
}

async function handleCommand(message) {
  if (!message.guild || message.author.bot) return;
  if (!message.content.startsWith(PREFIX)) return;

  const parts = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const command = parts.shift()?.toLowerCase();
  const query = parts.join(" ");

  if (command === "help") {
    const lines = [
      `**Comenzi disponibile**`,
      `**${PREFIX}play** — porneste playlistul default`,
      `**${PREFIX}play <piesa / link>** — cauta si reda piesa/playlistul sau il adauga in coada`,
      `**${PREFIX}playshuffle** — amesteca si porneste playlistul default`,
      `**${PREFIX}playshuffle <piesa / link>** — adauga in coada si amesteca tot inainte de redare`,
      `**${PREFIX}playnow <piesa / link>** — opreste piesa curenta, o reda imediat pe cea ceruta, apoi continua cu coada`,
      `**${PREFIX}skip** — sare peste piesa curenta`,
      `**${PREFIX}pause** — pune pauza`,
      `**${PREFIX}resume** — reia redarea`,
      `**${PREFIX}queue** — arata piesa curenta si urmatoarele 15 din coada`,
      `**${PREFIX}stop** — opreste muzica, goleste coada si scoate botul din canal`,
      `**${PREFIX}help** — afiseaza aceasta lista`,
      ``,
      `Pe butoanele playerului ai si: coada, prev, play/pause, skip, autoplay, volum, loop, shuffle si stop.`,
    ];
    return message.reply({
      components: [buildNoticeContainer(lines.join("\n"))],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  }

  if (command === "play" || command === "playnow" || command === "playshuffle") {
    const isPlayNow = command === "playnow";
    const isPlayShuffle = command === "playshuffle";
    const voiceChannel = message.member?.voice?.channel;
    if (!voiceChannel) {
      return message.reply("Intra mai intai intr-un canal vocal.");
    }

    if (isPlayNow && !query) {
      return message.reply(`Scrie un nume de piesa sau un link dupa ${PREFIX}playnow.`);
    }

    const targetQuery = query || String(DEFAULT_PLAYLIST_URL || "").trim();
    if (!targetQuery) {
      return message.reply("Nu ai setat un playlist default in default_playlist.txt.");
    }

    const existing = getState(message.guild.id);
    if (existing && existing.voiceChannelId !== voiceChannel.id) {
      return message.reply(`Botul e deja in alt canal vocal. Foloseste ${PREFIX}stop mai intai.`);
    }

    const hadConnection = Boolean(existing);
    const t0 = Date.now();
    const statusPromise = message.reply("Caut...").catch(() => null);
    const tracksPromise = getTracks(targetQuery, message.author.id).then((res) => {
      console.log(`[timing] getTracks: ${Date.now() - t0}ms (${res.tracks.length} tracks)`);
      return res;
    });
    const connectionPromise = ensureConnection(message.guild, voiceChannel, message.channel).then((res) => {
      console.log(`[timing] voice connect: ${Date.now() - t0}ms`);
      return res;
    });

    const [tracksRes, connRes] = await Promise.allSettled([tracksPromise, connectionPromise]);

    if (tracksRes.status === "rejected") {
      if (!hadConnection) cleanupGuild(message.guild.id, "tracks_error");
      console.error(tracksRes.reason);
      const statusMsg = await statusPromise;
      return statusMsg?.edit(`Nu am putut incarca piesa: ${tracksRes.reason.message}`).catch(() => {});
    }

    const { tracks, playlistTitle } = tracksRes.value;
    if (tracks.length === 0) {
      if (!hadConnection) cleanupGuild(message.guild.id, "no_results");
      const statusMsg = await statusPromise;
      return statusMsg?.edit("Nu am gasit niciun rezultat.").catch(() => {});
    }

    if (connRes.status === "rejected") {
      console.error(connRes.reason);
      const statusMsg = await statusPromise;
      return statusMsg?.edit("Nu m-am putut conecta la canalul vocal.").catch(() => {});
    }

    if (connRes.value.error) {
      const statusMsg = await statusPromise;
      return statusMsg?.edit(connRes.value.error).catch(() => {});
    }

    const { state } = connRes.value;
    const wasActive = Boolean(state.current) || state.player.state.status !== AudioPlayerStatus.Idle;

    if (isPlayNow && wasActive) {
      state.queue = [...tracks, ...state.queue];
      state.skipLoop = true;
      setNextReason(message.guild.id, "playnow");
      if (state.player.state.status === AudioPlayerStatus.Idle) {
        playNext(message.guild.id, "playnow");
      } else {
        state.player.stop(true);
      }
      const statusMsg = await statusPromise;
      if (tracks.length > 1) {
        const label = playlistTitle ? `**${playlistTitle}**` : "playlist";
        await statusMsg?.edit(`Redau acum din ${label} (${tracks.length} piese puse primele in coada).`).catch(() => {});
      } else {
        statusMsg?.delete().catch(() => {});
      }
    } else if (wasActive) {
      state.queue.push(...tracks);
      if (isPlayShuffle && state.queue.length > 1) {
        shuffleArray(state.queue);
      }
      prefetchNext(message.guild.id, isPlayShuffle ? "playshuffle_queue" : "queue_add");
      updatePanel(state);
      const statusMsg = await statusPromise;
      if (isPlayShuffle && state.queue.length > 1) {
        if (tracks.length > 1) {
          const label = playlistTitle ? `**${playlistTitle}**` : "playlist";
          await statusMsg?.edit(`Adaugat ${tracks.length} piese din ${label} si amestecat coada (${state.queue.length} piese).`).catch(() => {});
        } else {
          await statusMsg?.edit(`Adaugat **${tracks[0].title}** si amestecat coada (${state.queue.length} piese).`).catch(() => {});
        }
      } else if (tracks.length > 1) {
        const label = playlistTitle ? `**${playlistTitle}**` : "playlist";
        await statusMsg?.edit(`Adaugat ${tracks.length} piese din ${label}.`).catch(() => {});
      } else {
        await statusMsg?.edit(`Adaugat in coada: **${tracks[0].title}**`).catch(() => {});
      }
    } else {
      state.queue.push(...tracks);
      if (isPlayShuffle && state.queue.length > 1) {
        shuffleArray(state.queue);
      }
      playNext(message.guild.id, isPlayShuffle ? "playshuffle" : "play");
      const statusMsg = await statusPromise;
      if (tracks.length > 1) {
        const label = playlistTitle ? `**${playlistTitle}**` : "playlist";
        const actionText = isPlayShuffle ? "Incarcat si amestecat" : "Incarcat";
        await statusMsg?.edit(`${actionText} ${tracks.length} piese din ${label}.`).catch(() => {});
      } else {
        statusMsg?.delete().catch(() => {});
      }
    }
    return;
  }

  const state = getState(message.guild.id);
  if (!state) return;

  if (command === "skip") {
    if (state.current || state.queue.length > 0) {
      state.skipLoop = true;
      setNextReason(message.guild.id, "skip_command");
      if (state.player.state.status === AudioPlayerStatus.Idle) {
        playNext(message.guild.id, "skip_command");
      } else {
        state.player.stop(true);
      }
      await message.reply("Sarit peste piesa.");
    } else {
      await message.reply("Nu se reda nimic acum.");
    }
  } else if (command === "pause") {
    const status = state.player.state.status;
    if (status === AudioPlayerStatus.Playing || status === AudioPlayerStatus.Buffering) {
      state.player.pause();
      await updatePanel(state);
      await message.reply("Pauza.");
    }
  } else if (command === "resume") {
    if (state.player.state.status === AudioPlayerStatus.Paused) {
      state.player.unpause();
      await updatePanel(state);
      await message.reply("Am reluat redarea.");
    }
  } else if (command === "queue") {
    const lines = [];
    if (state.current) {
      lines.push(`Acum: **${state.current.title}**`);
    }
    state.queue.slice(0, 15).forEach((track, i) => {
      lines.push(`${i + 1}. ${track.title}`);
    });
    if (lines.length === 0) {
      await message.reply("Coada e goala.");
    } else {
      await message.reply(lines.join("\n"));
    }
  } else if (command === "stop") {
    await stopAndDisable(message.guild.id);
    await message.reply("Am oprit muzica si am iesit din canal.");
  }
}

module.exports = {
  handleCommand,
};