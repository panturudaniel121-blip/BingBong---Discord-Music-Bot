const { spawn } = require("child_process");
const { PassThrough, Transform } = require("stream");
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
} = require("@discordjs/voice");
const { getAutoplayTrack } = require("./ytdlp");
const { buildPlayerContainer, sendNewPanel, disablePanel } = require("./panel");
const { formatDuration } = require("./format");
const { DEFAULT_VOLUME, MAX_HISTORY } = require("./config");

const queues = new Map();
const PREBUFFER_LIMIT_BYTES = 512 * 1024;
const PREFETCH_DELAY_MS = 1500;
const RETRY_DELAYS_MS = [800, 1500];
const ATTEMPT_PROFILES = [
  { name: "ipv4", args: ["--force-ipv4", "-f", "bestaudio/best"] },
  { name: "ipv4-m4a", args: ["--force-ipv4", "-f", "bestaudio[ext=m4a]/bestaudio/best"] },
  { name: "default", args: ["-f", "bestaudio/best"] },
];
const INTENTIONAL_TRIGGERS = new Set([
  "skip_button",
  "prev_button",
  "skip_command",
  "playnow",
  "stop",
  "voice_disconnected",
]);

function getState(guildId) {
  return queues.get(guildId);
}

function setNextReason(guildId, reason) {
  const state = queues.get(guildId);
  if (state) state.nextReason = reason;
}

function trackLabel(track) {
  if (!track) return "unknown";
  return `${track.title} [${track.id || "no-id"}]`;
}

function oneLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function isPermanentError(errText) {
  return /video unavailable|private video|this video is not available|has been removed|copyright|account associated with this video has been terminated|members[- ]only|join this channel|not available in your country|sign in to confirm your age|age[- ]restricted/i.test(
    String(errText || "")
  );
}

function logEndSummary(state, trigger, oldStatus = null) {
  const run = state.activeRun;
  if (!run || run.summaryLogged) return;
  run.summaryLogged = true;
  const playedMs = run.audioStartedAt ? Date.now() - run.audioStartedAt : 0;
  const durLabel = run.track.isLive ? "LIVE" : formatDuration(run.track.duration);
  const fromPart = oldStatus ? ` | from=${oldStatus}` : "";
  console.log(
    `[end #${run.id}] ${trackLabel(run.track)} | trigger=${trigger}${fromPart} | played=${formatDuration(playedMs / 1000)}/${durLabel} | mode=${run.mode} | profile=${run.profileName} | inBytes=${run.ytdlpBytes} | pcmBytes=${run.pcmBytes} | ytdlpExit=${run.ytdlpExit ?? "running"} | ffmpegExit=${run.ffmpegExit ?? "running"}`
  );
  if (!INTENTIONAL_TRIGGERS.has(trigger) && run.pcmBytes === 0) {
    console.error(
      `[NO_AUDIO #${run.id}] ${trackLabel(run.track)} | ${run.track.url} | ytdlpErr=${oneLine(run.ytdlpErr) || "none"} | ffmpegErr=${oneLine(run.ffmpegErr) || "none"}`
    );
  } else if (
    !INTENTIONAL_TRIGGERS.has(trigger) &&
    !run.track.isLive &&
    run.track.duration > 10 &&
    playedMs < (run.track.duration - 5) * 1000
  ) {
    console.error(
      `[SHORT_END #${run.id}] ${trackLabel(run.track)} | ${run.track.url} | played=${formatDuration(playedMs / 1000)}/${durLabel} | ytdlpErr=${oneLine(run.ytdlpErr) || "none"} | ffmpegErr=${oneLine(run.ffmpegErr) || "none"}`
    );
  }
}

function killPrebuffer(state, reason = "unknown") {
  if (state.prefetchTimer) {
    clearTimeout(state.prefetchTimer);
    state.prefetchTimer = null;
    state.pendingPrefetchTrack = null;
  }
  const pb = state.prebuffer;
  if (!pb) return;
  state.prebuffer = null;
  pb.killed = true;
  pb.chunks = [];
  console.log(
    `[prefetch] ABORT ${trackLabel(pb.track)} | reason=${reason} | bytes=${pb.totalBytes} | ended=${pb.ended} | exit=${pb.exitCode ?? "running"}`
  );
  pb.proc.stdout?.destroy();
  pb.proc.kill();
}

function killProcesses(state) {
  if (state.retryTimer) {
    clearTimeout(state.retryTimer);
    state.retryTimer = null;
  }
  if (state.failureTimer) {
    clearTimeout(state.failureTimer);
    state.failureTimer = null;
  }
  if (state.activeRun) {
    state.activeRun.killed = true;
  }
  if (state.ytdlp) {
    state.ytdlp.stdout?.destroy();
    state.ytdlp.kill();
    state.ytdlp = null;
  }
  if (state.ffmpeg) {
    state.ffmpeg.stdin?.destroy();
    state.ffmpeg.stdout?.destroy();
    state.ffmpeg.kill();
    state.ffmpeg = null;
  }
  if (state.inCounter) {
    state.inCounter.destroy();
    state.inCounter = null;
  }
  if (state.pcmCounter) {
    state.pcmCounter.destroy();
    state.pcmCounter = null;
  }
  if (state.passThrough) {
    state.passThrough.destroy();
    state.passThrough = null;
  }
}

function cleanupGuild(guildId, reason = "cleanup") {
  const state = queues.get(guildId);
  if (!state) return;
  logEndSummary(state, reason);
  state.destroyed = true;
  state.playId += 1;
  queues.delete(guildId);
  killPrebuffer(state, reason);
  killProcesses(state);
  state.current = null;
  state.activeRun = null;
  state.queue = [];
  state.resource = null;
  state.panelMessage = null;
  state.player.stop(true);
  if (state.connection.state.status !== VoiceConnectionStatus.Destroyed) {
    state.connection.destroy();
  }
}

async function stopAndDisable(guildId) {
  const state = queues.get(guildId);
  if (!state) return;
  const oldPanel = state.panelMessage;
  const disabledPanel = state.current ? buildPlayerContainer(state, true) : null;
  cleanupGuild(guildId, "stop");
  await disablePanel(oldPanel, disabledPanel);
}

function createPrebuffer(state, track) {
  const profile = ATTEMPT_PROFILES[0];
  console.log(`[prefetch] START ${trackLabel(track)} | ${track.url}`);
  const proc = spawn(
    "yt-dlp",
    [
      ...profile.args,
      "--no-playlist",
      "--quiet",
      "--no-warnings",
      "-o",
      "-",
      "--",
      track.url,
    ],
    { windowsHide: true }
  );

  const pb = {
    track,
    proc,
    chunks: [],
    totalBytes: 0,
    startedAt: Date.now(),
    readyLogged: false,
    ended: false,
    exitCode: null,
    killed: false,
    runInfo: null,
    onRunYtdlpClose: null,
    stderr: "",
    onData: null,
    onEnd: null,
    onClose: null,
  };

  pb.onData = (chunk) => {
    if (pb.killed) return;
    pb.chunks.push(chunk);
    pb.totalBytes += chunk.length;
    if (pb.totalBytes >= PREBUFFER_LIMIT_BYTES) {
      proc.stdout.pause();
      if (!pb.readyLogged) {
        pb.readyLogged = true;
        console.log(
          `[prefetch] READY ${trackLabel(track)} | ${pb.totalBytes}B in ${Date.now() - pb.startedAt}ms`
        );
      }
    }
  };

  pb.onEnd = () => {
    if (pb.killed) return;
    pb.ended = true;
  };

  pb.onClose = (code) => {
    if (pb.killed) return;
    pb.ended = true;
    pb.exitCode = code;
    if (pb.runInfo) {
      pb.runInfo.ytdlpExit = code;
      if (code !== 0 && !pb.runInfo.killed) {
        console.error(
          `[ytdlp-exit #${pb.runInfo.id}] ${trackLabel(track)} | code=${code} | inBytes=${pb.runInfo.ytdlpBytes} | err=${oneLine(pb.runInfo.ytdlpErr) || "none"}`
        );
      }
      if (pb.onRunYtdlpClose) pb.onRunYtdlpClose();
      return;
    }
    if (code !== 0 && pb.totalBytes === 0) {
      if (state.prebuffer === pb) {
        state.prebuffer = null;
      }
      if (isPermanentError(pb.stderr)) {
        track.prefetchPermanentError = oneLine(pb.stderr);
        console.error(
          `[prefetch] FAIL_PERMANENT ${trackLabel(track)} | ${track.url} | ${Date.now() - pb.startedAt}ms | exit=${code} | err=${track.prefetchPermanentError || "none"}`
        );
      } else {
        track.prefetchFailed = true;
        if (/403|forbidden/i.test(pb.stderr)) {
          track.prefetchWas403 = true;
        }
        console.error(
          `[prefetch] FAIL ${trackLabel(track)} | ${track.url} | ${Date.now() - pb.startedAt}ms | exit=${code} | err=${oneLine(pb.stderr) || "none"}`
        );
      }
    } else if (!pb.readyLogged) {
      pb.readyLogged = true;
      console.log(
        `[prefetch] READY ${trackLabel(track)} | ${pb.totalBytes}B in ${Date.now() - pb.startedAt}ms | ended=true | exit=${code}`
      );
    }
  };

  proc.on("error", (err) => {
    if (pb.killed) return;
    pb.ended = true;
    pb.exitCode = -1;
    if (pb.runInfo) {
      pb.runInfo.ytdlpExit = -1;
      pb.runInfo.ytdlpErr += err.message;
      console.error(`[ytdlp #${pb.runInfo.id}] spawn error | ${trackLabel(track)} | ${err.message}`);
      if (pb.onRunYtdlpClose) pb.onRunYtdlpClose();
    } else {
      if (state.prebuffer === pb) {
        state.prebuffer = null;
      }
      track.prefetchFailed = true;
      pb.stderr += err.message;
      console.error(`[prefetch] ERROR ${trackLabel(track)} | ${err.message}`);
    }
  });

  proc.stdout.on("error", () => {});

  proc.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    if (pb.killed) {
      if (pb.runInfo && text.trim()) {
        console.log(`[ytdlp after-kill #${pb.runInfo.id}] ${trackLabel(track)} | ${oneLine(text)}`);
      }
      return;
    }
    if (pb.runInfo) {
      pb.runInfo.ytdlpErr += text;
      if (pb.runInfo.killed) {
        if (text.trim()) {
          console.log(`[ytdlp after-kill #${pb.runInfo.id}] ${trackLabel(track)} | ${oneLine(text)}`);
        }
      } else if (text.trim()) {
        console.error(`[ytdlp #${pb.runInfo.id}] ${trackLabel(track)} | ${oneLine(text)}`);
      }
    } else {
      pb.stderr += text;
    }
  });

  proc.stdout.on("data", pb.onData);
  proc.stdout.on("end", pb.onEnd);
  proc.on("close", pb.onClose);

  return pb;
}

function prefetchNext(guildId, reason = "next") {
  const state = queues.get(guildId);
  if (!state || state.destroyed) return;

  const first = state.queue[0];
  if (!first || first.prefetchFailed || first.prefetchPermanentError) {
    killPrebuffer(state, first ? "prefetch_skipped" : "queue_empty");
    return;
  }

  if (state.prebuffer && state.prebuffer.track === first) {
    return;
  }

  if (state.pendingPrefetchTrack === first && state.prefetchTimer) {
    return;
  }

  killPrebuffer(state, reason);
  state.pendingPrefetchTrack = first;
  state.prefetchTimer = setTimeout(() => {
    state.prefetchTimer = null;
    state.pendingPrefetchTrack = null;
    if (state.destroyed) return;
    if (state.queue[0] !== first || first.prefetchFailed || first.prefetchPermanentError) return;
    if (state.prebuffer && state.prebuffer.track === first) return;
    state.prebuffer = createPrebuffer(state, first);
  }, PREFETCH_DELAY_MS);
}

function claimPrebuffer(state, track) {
  const pb = state.prebuffer;
  if (!pb) {
    return { pb: null, missReason: track.prefetchFailed ? "prefetch_failed" : "none" };
  }
  if (pb.track !== track) {
    return { pb: null, missReason: "different_track" };
  }
  state.prebuffer = null;
  pb.proc.stdout.removeListener("data", pb.onData);
  pb.proc.stdout.removeListener("end", pb.onEnd);
  if (pb.ended && pb.totalBytes === 0) {
    pb.killed = true;
    return { pb: null, missReason: "prefetch_failed" };
  }
  return { pb, missReason: null };
}

function handlePreAudioFailure(state, runInfo, myPlayId, trigger) {
  if (runInfo.killed || state.destroyed || state.playId !== myPlayId) return;
  const track = runInfo.track;
  const errSummary = oneLine(runInfo.ytdlpErr) || oneLine(runInfo.ffmpegErr) || "none";
  const permanent = isPermanentError(runInfo.ytdlpErr);

  if (permanent) {
    track.prefetchPermanentError = errSummary;
    killProcesses(state);
    state.activeRun = null;
    console.error(
      `[SKIP #${myPlayId}] ${trackLabel(track)} | ${track.url} | reason=unavailable | err=${errSummary}`
    );
    state.skipLoop = true;
    state.fromHistory = true;
    playNext(state.guildId, "unavailable");
    return;
  }

  const nextAttemptIndex = runInfo.attemptIndex + 1;
  if (nextAttemptIndex < ATTEMPT_PROFILES.length) {
    const delayMs = RETRY_DELAYS_MS[Math.min(runInfo.attemptIndex, RETRY_DELAYS_MS.length - 1)];
    const nextProfile = ATTEMPT_PROFILES[nextAttemptIndex];
    killProcesses(state);
    console.warn(
      `[RETRY #${myPlayId}] ${trackLabel(track)} | attempt=${nextAttemptIndex + 1}/${ATTEMPT_PROFILES.length} | profile=${nextProfile.name} | delay=${delayMs}ms | prevErr=${errSummary}`
    );
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null;
      if (state.destroyed || state.playId !== myPlayId) return;
      startAttempt(state, track, myPlayId, nextAttemptIndex, null, trigger, null);
    }, delayMs);
    return;
  }

  killProcesses(state);
  state.activeRun = null;
  console.error(
    `[SKIP #${myPlayId}] ${trackLabel(track)} | ${track.url} | reason=all_attempts_failed | attempts=${ATTEMPT_PROFILES.length} | err=${errSummary}`
  );
  state.skipLoop = true;
  state.fromHistory = true;
  playNext(state.guildId, "all_attempts_failed");
}

function startAttempt(state, track, myPlayId, attemptIndex, prebuffer, trigger, missReason) {
  if (state.destroyed || state.playId !== myPlayId) {
    if (prebuffer) {
      prebuffer.killed = true;
      prebuffer.chunks = [];
      prebuffer.proc.stdout?.destroy();
      prebuffer.proc.kill();
    }
    return;
  }

  const profile = ATTEMPT_PROFILES[attemptIndex];
  const mode = prebuffer ? "prebuffered" : "cold";
  const runInfo = {
    id: myPlayId,
    track,
    mode,
    attemptIndex,
    profileName: profile.name,
    started: false,
    startedAt: Date.now(),
    audioStartedAt: null,
    ytdlpBytes: 0,
    pcmBytes: 0,
    ytdlpExit: prebuffer && prebuffer.ended ? prebuffer.exitCode : null,
    ffmpegExit: null,
    ytdlpErr: prebuffer ? prebuffer.stderr : "",
    ffmpegErr: "",
    killed: false,
    summaryLogged: false,
  };
  state.activeRun = runInfo;

  const missPart = missReason ? ` | miss=${missReason}` : "";
  console.log(
    `[start #${myPlayId}] ${trackLabel(track)} | ${track.url} | trigger=${trigger} | mode=${mode} | attempt=${attemptIndex + 1}/${ATTEMPT_PROFILES.length} | profile=${profile.name}${missPart} | queueLeft=${state.queue.length}`
  );

  const t0 = runInfo.startedAt;
  const ffmpeg = spawn(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-fflags",
      "nobuffer",
      "-analyzeduration",
      "0",
      "-probesize",
      "256k",
      "-i",
      "pipe:0",
      "-vn",
      "-f",
      "s16le",
      "-ar",
      "48000",
      "-ac",
      "2",
      "pipe:1",
    ],
    { windowsHide: true }
  );

  const passThrough = new PassThrough();
  const inCounter = new Transform({
    transform(chunk, _enc, cb) {
      runInfo.ytdlpBytes += chunk.length;
      cb(null, chunk);
    },
  });
  const pcmCounter = new Transform({
    transform(chunk, _enc, cb) {
      if (state.destroyed || state.playId !== myPlayId) {
        cb();
        return;
      }
      runInfo.pcmBytes += chunk.length;
      cb(null, chunk);
    },
  });

  state.ffmpeg = ffmpeg;
  state.passThrough = passThrough;
  state.inCounter = inCounter;
  state.pcmCounter = pcmCounter;

  let failureHandled = false;
  let failureTimer = null;

  const finishPreAudioFailure = () => {
    if (failureHandled || runInfo.started || runInfo.killed || state.destroyed || state.playId !== myPlayId) {
      return;
    }
    failureHandled = true;
    if (failureTimer) {
      clearTimeout(failureTimer);
      failureTimer = null;
      state.failureTimer = null;
    }
    handlePreAudioFailure(state, runInfo, myPlayId, trigger);
  };

  passThrough.on("error", () => {});
  inCounter.on("error", () => {});
  pcmCounter.on("error", () => {});
  ffmpeg.on("error", (err) => {
    runInfo.ffmpegExit = -1;
    runInfo.ffmpegErr += err.message;
    console.error(`[ffmpeg #${myPlayId}] spawn error | ${trackLabel(track)} | ${err.message}`);
    if (!runInfo.started) finishPreAudioFailure();
  });
  ffmpeg.stdin.on("error", () => {});
  ffmpeg.stdout.on("error", () => {});

  ffmpeg.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    runInfo.ffmpegErr += text;
    if (runInfo.killed) {
      if (text.trim()) {
        console.log(`[ffmpeg after-kill #${myPlayId}] ${trackLabel(track)} | ${oneLine(text)}`);
      }
    } else if (text.trim()) {
      console.error(`[ffmpeg #${myPlayId}] ${trackLabel(track)} | ${oneLine(text)}`);
    }
  });

  ffmpeg.stdout.once("data", (firstChunk) => {
    if (runInfo.killed || state.destroyed || state.playId !== myPlayId) {
      ffmpeg.kill();
      return;
    }
    runInfo.started = true;
    if (failureTimer) {
      clearTimeout(failureTimer);
      failureTimer = null;
      state.failureTimer = null;
    }
    track.prefetchFailed = false;
    track.prefetchWas403 = false;
    runInfo.audioStartedAt = Date.now();
    console.log(
      `[AUDIO_START #${myPlayId}] ${runInfo.audioStartedAt - t0}ms | ${trackLabel(track)} | mode=${mode} | attempt=${attemptIndex + 1}/${ATTEMPT_PROFILES.length} | profile=${profile.name}`
    );
    pcmCounter.pipe(passThrough);
    pcmCounter.write(firstChunk);
    ffmpeg.stdout.pipe(pcmCounter);

    const resource = createAudioResource(passThrough, {
      inputType: StreamType.Raw,
      inlineVolume: true,
    });

    resource.volume?.setVolume(state.volume / 100);
    state.resource = resource;
    state.player.play(resource);
    sendNewPanel(state);
    prefetchNext(state.guildId, "track_changed");
  });

  ffmpeg.on("close", (code) => {
    runInfo.ffmpegExit = code;
    if (runInfo.started) {
      if (!pcmCounter.writableEnded && !pcmCounter.destroyed) {
        pcmCounter.end();
      }
      if (code !== 0 && !runInfo.killed) {
        console.error(
          `[ffmpeg-exit #${myPlayId}] ${trackLabel(track)} | code=${code} | inBytes=${runInfo.ytdlpBytes} | pcmBytes=${runInfo.pcmBytes} | err=${oneLine(runInfo.ffmpegErr) || "none"}`
        );
      }
      return;
    }
    if (runInfo.killed || state.destroyed || state.playId !== myPlayId) return;
    if (runInfo.ytdlpExit !== null) {
      finishPreAudioFailure();
    } else if (!failureTimer) {
      failureTimer = setTimeout(finishPreAudioFailure, 300);
      state.failureTimer = failureTimer;
    }
  });

  if (prebuffer) {
    prebuffer.runInfo = runInfo;
    prebuffer.onRunYtdlpClose = () => {
      if (!ffmpeg.stdin.destroyed && !ffmpeg.stdin.writableEnded) {
        ffmpeg.stdin.end();
      }
      if (!runInfo.started && runInfo.ffmpegExit !== null) {
        finishPreAudioFailure();
      }
    };
    for (const chunk of prebuffer.chunks) {
      if (!ffmpeg.stdin.destroyed) {
        runInfo.ytdlpBytes += chunk.length;
        ffmpeg.stdin.write(chunk);
      }
    }
    prebuffer.chunks = [];
    if (prebuffer.ended) {
      if (!ffmpeg.stdin.destroyed && !ffmpeg.stdin.writableEnded) {
        ffmpeg.stdin.end();
      }
      if (prebuffer.exitCode && prebuffer.exitCode !== 0) {
        console.error(
          `[ytdlp #${myPlayId}] ${trackLabel(track)} | ended during prefetch | code=${prebuffer.exitCode} | bytes=${runInfo.ytdlpBytes} | err=${oneLine(prebuffer.stderr) || "none"}`
        );
      }
    } else {
      const ytdlp = prebuffer.proc;
      state.ytdlp = ytdlp;
      ytdlp.stdout.pipe(inCounter).pipe(ffmpeg.stdin);
      ytdlp.stdout.resume();
    }
  } else {
    const ytdlp = spawn(
      "yt-dlp",
      [
        ...profile.args,
        "--no-playlist",
        "--quiet",
        "--no-warnings",
        "-o",
        "-",
        "--",
        track.url,
      ],
      { windowsHide: true }
    );

    state.ytdlp = ytdlp;

    ytdlp.on("error", (err) => {
      runInfo.ytdlpExit = -1;
      runInfo.ytdlpErr += err.message;
      console.error(`[ytdlp #${myPlayId}] spawn error | ${trackLabel(track)} | ${err.message}`);
      if (!ffmpeg.stdin.destroyed && !ffmpeg.stdin.writableEnded) {
        ffmpeg.stdin.end();
      }
      if (!runInfo.started && runInfo.ffmpegExit !== null) {
        finishPreAudioFailure();
      }
    });
    ytdlp.stdout.on("error", () => {});
    ytdlp.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      runInfo.ytdlpErr += text;
      if (runInfo.killed) {
        if (text.trim()) {
          console.log(`[ytdlp after-kill #${myPlayId}] ${trackLabel(track)} | ${oneLine(text)}`);
        }
      } else if (text.trim()) {
        console.error(`[ytdlp #${myPlayId}] ${trackLabel(track)} | ${oneLine(text)}`);
      }
    });

    ytdlp.stdout.pipe(inCounter).pipe(ffmpeg.stdin);
    ytdlp.on("close", (code) => {
      runInfo.ytdlpExit = code;
      if (code !== 0 && !runInfo.killed) {
        console.error(
          `[ytdlp-exit #${myPlayId}] ${trackLabel(track)} | code=${code} | inBytes=${runInfo.ytdlpBytes} | err=${oneLine(runInfo.ytdlpErr) || "none"}`
        );
      }
      if (!ffmpeg.stdin.destroyed && !ffmpeg.stdin.writableEnded) {
        ffmpeg.stdin.end();
      }
      if (!runInfo.started && runInfo.ffmpegExit !== null) {
        finishPreAudioFailure();
      }
    });
  }
}

function playNext(guildId, reason = null) {
  const state = queues.get(guildId);
  if (!state || state.destroyed) return;

  const trigger = reason || state.nextReason || "stream_ended";
  state.nextReason = null;

  logEndSummary(state, trigger);

  const myPlayId = ++state.playId;
  killProcesses(state);

  const prevCurrent = state.current;
  const skipLoop = state.skipLoop;
  const fromHistory = state.fromHistory;
  state.skipLoop = false;
  state.fromHistory = false;

  let track = null;
  let effectiveTrigger = trigger;

  if (!skipLoop && state.loop === "track" && prevCurrent) {
    track = prevCurrent;
    effectiveTrigger = `${trigger}->track_loop`;
  } else {
    if (prevCurrent && !fromHistory) {
      state.history.push(prevCurrent);
      if (state.history.length > MAX_HISTORY) state.history.shift();
      if (state.loop === "queue") {
        state.queue.push(prevCurrent);
      }
    }
    track = state.queue.shift() || null;
  }

  if (!track) {
    state.activeRun = null;
    if (state.autoplay && prevCurrent) {
      state.current = null;
      state.loadingAutoplay = true;
      console.log(`[autoplay] SEARCH seed=${trackLabel(prevCurrent)}`);
      getAutoplayTrack(prevCurrent, state.playedIds, prevCurrent.requesterId)
        .then((nextAuto) => {
          const active = queues.get(guildId);
          if (!active || active.destroyed || active.playId !== myPlayId) return;
          active.loadingAutoplay = false;
          if (active.current || active.queue.length > 0) return;
          if (!nextAuto) {
            console.log("[autoplay] NONE found");
            if (active.panelMessage) {
              const ended = buildPlayerContainer(active, true, prevCurrent);
              disablePanel(active.panelMessage, ended);
            }
            return;
          }
          console.log(`[autoplay] FOUND ${trackLabel(nextAuto)}`);
          active.queue.push(nextAuto);
          playNext(guildId, "autoplay");
        })
        .catch((err) => {
          console.error(`[autoplay] ERROR ${err?.message || err}`);
          const active = queues.get(guildId);
          if (active) active.loadingAutoplay = false;
        });
      return;
    }

    console.log(`[queue] EMPTY | lastTrigger=${trigger}`);
    state.current = null;
    if (state.panelMessage && prevCurrent) {
      const ended = buildPlayerContainer(state, true, prevCurrent);
      disablePanel(state.panelMessage, ended);
    }
    return;
  }

  state.current = track;
  if (track.id) state.playedIds.add(track.id);

  if (track.prefetchPermanentError) {
    state.activeRun = null;
    console.error(
      `[SKIP #${myPlayId}] ${trackLabel(track)} | ${track.url} | reason=unavailable | err=${track.prefetchPermanentError}`
    );
    state.skipLoop = true;
    state.fromHistory = true;
    playNext(guildId, "unavailable");
    return;
  }

  const { pb, missReason } = claimPrebuffer(state, track);
  const startAttemptIndex = !pb && track.prefetchWas403 ? 1 : 0;
  startAttempt(state, track, myPlayId, startAttemptIndex, pb, effectiveTrigger, missReason);
}

async function ensureConnection(guild, voiceChannel, textChannel) {
  let state = queues.get(guild.id);
  if (state) {
    if (state.voiceChannelId !== voiceChannel.id) {
      return { error: "Botul e deja in alt canal vocal. Foloseste !stop mai intai." };
    }
    state.textChannel = textChannel;
    return { state };
  }

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
  });

  const player = createAudioPlayer();
  connection.subscribe(player);

  state = {
    guildId: guild.id,
    connection,
    player,
    voiceChannelId: voiceChannel.id,
    textChannel,
    panelMessage: null,
    queue: [],
    history: [],
    playedIds: new Set(),
    current: null,
    activeRun: null,
    nextReason: null,
    volume: DEFAULT_VOLUME,
    loop: "off",
    autoplay: false,
    skipLoop: false,
    fromHistory: false,
    loadingAutoplay: false,
    destroyed: false,
    playId: 0,
    prebuffer: null,
    pendingPrefetchTrack: null,
    prefetchTimer: null,
    retryTimer: null,
    failureTimer: null,
    inCounter: null,
    pcmCounter: null,
    passThrough: null,
    resource: null,
    ytdlp: null,
    ffmpeg: null,
  };

  queues.set(guild.id, state);

  player.on(AudioPlayerStatus.Idle, (oldState) => {
    if (!queues.has(guild.id) || state.destroyed) return;
    if (!state.activeRun || !state.activeRun.started) return;
    const trigger = state.nextReason || "stream_ended";
    logEndSummary(state, trigger, oldState?.status || null);
    playNext(guild.id, trigger);
  });

  player.on("error", (err) => {
    console.error(
      `[player-error #${state.activeRun?.id ?? "?"}] ${trackLabel(state.current)} | ${err.message}`
    );
    if (!queues.has(guild.id) || state.destroyed) return;
    logEndSummary(state, "player_error");
    playNext(guild.id, "player_error");
  });

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5000),
      ]);
    } catch {
      cleanupGuild(guild.id, "voice_disconnected");
    }
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 15000);
  } catch (err) {
    cleanupGuild(guild.id, "voice_connect_failed");
    throw err;
  }

  return { state };
}

module.exports = {
  getState,
  setNextReason,
  ensureConnection,
  playNext,
  prefetchNext,
  cleanupGuild,
  stopAndDisable,
};