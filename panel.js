const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
} = require("discord.js");
const { AudioPlayerStatus } = require("@discordjs/voice");
const {
  escapeLinkText,
  escapeLinkUrl,
  formatDuration,
  formatTotalDuration,
} = require("./format");
const { MIN_VOLUME, MAX_VOLUME, PANEL_COLOR, NOTICE_COLOR } = require("./config");

function buildNoticeContainer(text, color = NOTICE_COLOR) {
  return new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

async function replyNotice(interaction, text, color = NOTICE_COLOR) {
  try {
    await interaction.reply({
      components: [buildNoticeContainer(text, color)],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    console.error("Notice reply error:", err.message);
  }
}

function buildPlayerContainer(state, disabled = false, trackOverride = null) {
  const track = trackOverride || state.current;
  if (!track) return null;

  const isPaused = state.player.state.status === AudioPlayerStatus.Paused;
  const totalQueueSeconds = state.queue.reduce((sum, item) => sum + (item.duration || 0), 0);

  const container = new ContainerBuilder().setAccentColor(PANEL_COLOR);

  const titleText = `[${escapeLinkText(track.title)}](${escapeLinkUrl(track.url)})`;
  const artistText = track.channelUrl
    ? `[${escapeLinkText(track.artist)}](${escapeLinkUrl(track.channelUrl)})`
    : escapeLinkText(track.artist);
  const durationText = track.isLive ? "LIVE" : formatDuration(track.duration);
  const infoText = `${titleText}\n**Song by:** ${artistText}\n${durationText} • <@${track.requesterId}>`;

  if (track.thumbnail) {
    const section = new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(infoText))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(track.thumbnail));
    container.addSectionComponents(section);
  } else {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(infoText));
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small)
  );

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("music_queue")
      .setEmoji("📋")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("music_prev")
      .setEmoji("⏮️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || state.history.length === 0),
    new ButtonBuilder()
      .setCustomId("music_toggle")
      .setEmoji(isPaused ? "▶️" : "⏸️")
      .setStyle(isPaused ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("music_next")
      .setEmoji("⏭️")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("music_autoplay")
      .setEmoji("♾️")
      .setStyle(state.autoplay ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(disabled)
  );

  const loopEmoji = state.loop === "track" ? "🔂" : "🔁";
  const loopStyle = state.loop === "off" ? ButtonStyle.Secondary : ButtonStyle.Success;

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("music_voldown")
      .setEmoji("🔉")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || state.volume <= MIN_VOLUME),
    new ButtonBuilder()
      .setCustomId("music_loop")
      .setEmoji(loopEmoji)
      .setStyle(loopStyle)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("music_stop")
      .setEmoji("⏹️")
      .setStyle(ButtonStyle.Danger)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("music_shuffle")
      .setEmoji("🔀")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled),
    new ButtonBuilder()
      .setCustomId("music_volup")
      .setEmoji("🔊")
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(disabled || state.volume >= MAX_VOLUME)
  );

  container.addActionRowComponents(row1, row2);

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `Songs: **${state.queue.length}**  •  Queue: **${formatTotalDuration(totalQueueSeconds)}**  •  Volume: **${state.volume}%**`
    )
  );

  return container;
}

async function sendNewPanel(state) {
  const container = buildPlayerContainer(state);
  if (!container || !state.textChannel) return;
  const oldPanel = state.panelMessage;
  state.panelMessage = null;
  if (oldPanel) {
    oldPanel.delete().catch(() => {});
  }
  try {
    const msg = await state.textChannel.send({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
    if (!state.destroyed) {
      state.panelMessage = msg;
    }
  } catch (err) {
    console.error("Panel send error:", err.message);
  }
}

async function updatePanel(state) {
  if (!state.panelMessage || !state.current) return;
  const container = buildPlayerContainer(state);
  if (!container) return;
  try {
    await state.panelMessage.edit({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    console.error("Panel edit error:", err.message);
  }
}

async function disablePanel(panelMessage, container) {
  if (!panelMessage || !container) return;
  await panelMessage
    .edit({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    })
    .catch(() => {});
}

module.exports = {
  buildNoticeContainer,
  replyNotice,
  buildPlayerContainer,
  sendNewPanel,
  updatePanel,
  disablePanel,
};