const { AudioPlayerStatus } = require("@discordjs/voice");
const { getState, setNextReason, playNext, prefetchNext, stopAndDisable } = require("./player");
const { replyNotice, updatePanel } = require("./panel");
const { escapeLinkText, escapeLinkUrl, formatDuration } = require("./format");
const { MIN_VOLUME, MAX_VOLUME, VOLUME_STEP } = require("./config");

async function handleButton(interaction) {
  if (!interaction.isButton() || !interaction.guild) return;
  if (!interaction.customId.startsWith("music_")) return;

  const state = getState(interaction.guild.id);
  if (!state) {
    return replyNotice(interaction, "The player is not active right now.");
  }

  const memberChannel = interaction.member?.voice?.channel;
  if (!memberChannel || memberChannel.id !== state.voiceChannelId) {
    return replyNotice(interaction, "Join the same voice channel as the bot to use these controls.");
  }

  const id = interaction.customId;

  if (id === "music_queue") {
    const lines = [];
    if (state.current) {
      const dur = state.current.isLive ? "LIVE" : formatDuration(state.current.duration);
      lines.push(`**Now:** [${escapeLinkText(state.current.title)}](${escapeLinkUrl(state.current.url)}) • ${dur}`);
    }
    if (state.queue.length === 0) {
      lines.push("Queue is empty.");
    } else {
      lines.push("");
      state.queue.slice(0, 15).forEach((track, i) => {
        const dur = track.isLive ? "LIVE" : formatDuration(track.duration);
        lines.push(`${i + 1}. ${escapeLinkText(track.title)} • ${dur} • <@${track.requesterId}>`);
      });
      if (state.queue.length > 15) {
        lines.push(`...and ${state.queue.length - 15} more.`);
      }
    }
    return replyNotice(interaction, lines.join("\n"));
  }

  if (id === "music_prev") {
    if (state.history.length === 0) {
      return replyNotice(interaction, "No previous song in history.");
    }
    const prev = state.history.pop();
    if (state.current) {
      state.queue.unshift(state.current);
    }
    state.queue.unshift(prev);
    state.skipLoop = true;
    state.fromHistory = true;
    setNextReason(interaction.guild.id, "prev_button");
    const wasIdle = state.player.state.status === AudioPlayerStatus.Idle;
    replyNotice(interaction, "**Previous** track.");
    if (wasIdle) {
      playNext(interaction.guild.id, "prev_button");
    } else {
      state.player.stop(true);
    }
    return;
  }

  if (id === "music_toggle") {
    const status = state.player.state.status;
    if (status === AudioPlayerStatus.Paused) {
      state.player.unpause();
      await replyNotice(interaction, "**Resumed** the player.");
      await updatePanel(state);
    } else if (status === AudioPlayerStatus.Playing || status === AudioPlayerStatus.Buffering) {
      state.player.pause();
      await replyNotice(interaction, "**Paused** the player.");
      await updatePanel(state);
    } else {
      await replyNotice(interaction, "Nothing is playing right now.");
    }
    return;
  }

  if (id === "music_next") {
    if (!state.current && state.queue.length === 0) {
      return replyNotice(interaction, "Nothing to skip.");
    }
    state.skipLoop = true;
    setNextReason(interaction.guild.id, "skip_button");
    const wasIdle = state.player.state.status === AudioPlayerStatus.Idle;
    replyNotice(interaction, "**Skipped** the current track.");
    if (wasIdle) {
      playNext(interaction.guild.id, "skip_button");
    } else {
      state.player.stop(true);
    }
    return;
  }

  if (id === "music_autoplay") {
    state.autoplay = !state.autoplay;
    await replyNotice(interaction, `**Autoplay** ${state.autoplay ? "enabled" : "disabled"}.`);
    await updatePanel(state);
    return;
  }

  if (id === "music_voldown") {
    state.volume = Math.max(MIN_VOLUME, state.volume - VOLUME_STEP);
    state.resource?.volume?.setVolume(state.volume / 100);
    await replyNotice(interaction, `Volume set to **${state.volume}%**.`);
    await updatePanel(state);
    return;
  }

  if (id === "music_volup") {
    state.volume = Math.min(MAX_VOLUME, state.volume + VOLUME_STEP);
    state.resource?.volume?.setVolume(state.volume / 100);
    await replyNotice(interaction, `Volume set to **${state.volume}%**.`);
    await updatePanel(state);
    return;
  }

  if (id === "music_loop") {
    const order = ["off", "track", "queue"];
    const nextIdx = (order.indexOf(state.loop) + 1) % order.length;
    state.loop = order[nextIdx];
    const labels = { off: "Off", track: "Track", queue: "Queue" };
    await replyNotice(interaction, `**Loop** mode: **${labels[state.loop]}**.`);
    await updatePanel(state);
    return;
  }

  if (id === "music_shuffle") {
    if (state.queue.length < 2) {
      return replyNotice(interaction, "Need at least **2** songs in queue to shuffle.");
    }
    for (let i = state.queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
    }
    prefetchNext(interaction.guild.id, "shuffle");
    await replyNotice(interaction, `**Shuffled** **${state.queue.length}** songs.`);
    return;
  }

  if (id === "music_stop") {
    await replyNotice(interaction, "**Stopped** the player.");
    await stopAndDisable(interaction.guild.id);
  }
}

module.exports = {
  handleButton,
};