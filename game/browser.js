const byId = id => document.getElementById(id);
const escaped = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const activePhases = new Set(["starting", "queued", "preparing", "running", "recording", "judging", "review"]);
const stages = {
  starting: "Connecting to the BluPe runner", queued: "Waiting for robot admission",
  preparing: "Preparing the arms", running: "Running on real arms",
  recording: "Preparing the replay", judging: "Gemini is judging the replay", review: "Verdict review"
};
let game, lastProjection = "", serverOffset = 0, refreshing = false;
let lastLaunchOptions = "", submittingProposal = false;
let pendingKeyRound = null, configuringRound = null;
const amount = new Map();
let featured, selectedSide, betting = false;
let lastAnnouncedReaction = 0;
const reactionLabels = { wave: "Waved", cheer: "Cheered" };
const chipNumber = new Intl.NumberFormat();
let cameraRobot, cameraImage, cameraPending = false, nextCameraCheck = 0;
const observerVideo = byId("observer-source");
const observerFrame = byId("observer-frame");
const observerStreams = {
  "robot-ba8413962083809c": { path: "/robo-house/index.m3u8", atlas: true },
  "yam-1": { path: "/live-video/hls/observer/index.m3u8", atlas: false }
};
let observerHls, observerStarted = 0, observerLastFrame = 0, observerNextStart = 0, lastMediaTime = -1;

function message(text) {
  const notice = byId("notice");
  notice.textContent = text;
  notice.hidden = !text;
}

async function ask(action, data = {}) {
  const response = await fetch("/api/game", { method:"POST", headers:{ "Content-Type":"application/json" },
    body:JSON.stringify({ id:crypto.randomUUID(), action, ...data }) });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  await load(true);
}

function button(action, id, text, quiet = false) {
  return `<button type="button" data-action="${action}" data-round="${escaped(id)}"${quiet ? ' class="quiet"' : ""}>${text}</button>`;
}

function launchSettings(round) {
  const duration = Number.isSafeInteger(round.duration) && round.duration > 0
    ? (round.duration % 60 === 0 ? `${round.duration / 60} min` : `${round.duration} sec`) : null;
  const settings = [
    ["Robot", round.robotLabel || round.robotId],
    ["Runner", round.policyLabel || round.policyId],
    ["Duration", duration]
  ].filter(([, value]) => value);
  return settings.length ? `<dl class="run-settings">${settings.map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${escaped(value)}</dd></div>`).join("")}</dl>` : "";
}

function roundCard(round, queue, active) {
  const actions = game.player && round.phase === "open";
  const isFeatured = round.id === featured?.id;
  const stake = round.stake ? `<p>Your stake: ${round.stake} chips on ${round.side.toUpperCase()}</p>` : "";
  const choice = actions && !round.needsSettings ? `<div class="controls">
    ${isFeatured ? '<a class="link" href="#featured">Bet on this challenge</a>' : `<input type="number" min="1" max="10000" step="1" aria-label="Chips to stake" data-chips="${escaped(round.id)}" value="${escaped(amount.get(round.id) ?? 5)}">
    ${button("yes", round.id, "Bet Yes", round.side === "no")}${button("no", round.id, "Bet No", round.side === "yes")}`}
    ${queue ? button("prioritize", round.id, "Move first", true) : ""}
    ${button("remove", round.id, "Remove", true)}
    ${queue && game.ready && !active ? button("start", round.id, "Run on BluPe") : ""}
    </div>` : "";
  const settings = round.needsSettings
    ? `<p>Choose a robot, runner, and duration to open betting.</p>${actions ? `<div class="controls">${button("configure", round.id, "Choose run settings")}${button("remove", round.id, "Remove", true)}</div>` : ""}`
    : `${launchSettings(round)}<p class="tally">YES ${round.totals.yes} · NO ${round.totals.no} chips</p>${stake}${choice}`;
  return `<article class="card"><h3>${escaped(round.question)}</h3><p>${escaped(round.task)} · ${escaped(round.setup)}</p>${settings}</article>`;
}

function activeCard(round) {
  const media = round.video ? `<video controls preload="metadata" src="${escaped(round.video)}"></video>` : "";
  const result = round.verdict ? `<p><strong>Gemini: ${escaped(round.verdict.toUpperCase())}</strong> · ${escaped(round.reason)}</p>
    <p>${escaped(round.evidence)} · ${escaped(round.judgeVersion ?? game.judge)}</p>` : "";
  const review = round.phase === "review" ? `<p><strong id="timer"></strong> · ${round.override
    ? round.veto ? "Override blocked" : "Proposed result: " + round.override.side.toUpperCase()
    : "Default result: " + (round.verdict === "yes" ? "YES" : "NO")}</p>
    ${game.player && !round.override ? button("override", round.id, "Propose override") : ""}
    ${game.player && round.override && !round.override.mine && !round.veto ? button("veto", round.id, "Block override") : ""}` : "";
  return `<h3>${escaped(round.question)}</h3><p>${[stages[round.phase],round.runner,round.approach,round.station].filter(Boolean).map(escaped).join(" · ")}</p>
    ${launchSettings(round)}<p>${escaped(round.message)}</p>${media}${result}${review}
    ${round.canStop ? button("stop", round.id, "Stop run", true) : ""}`;
}

function showBetError(text) {
  byId("featured-error").textContent = text;
  byId("featured-error").hidden = !text;
}

function renderFeatured(round) {
  if (round?.id !== featured?.id) {
    selectedSide = null;
    byId("featured-chips").value = Math.min(game.player?.balance || 5, 5);
    showBetError("");
  }
  featured = round;
  const ready = round?.phase === "open" && !round.needsSettings;
  const neverOpened = round?.phase === "open" && round.needsSettings;
  byId("featured-status").textContent = ready ? "Bets open" : neverOpened ? "Awaiting run settings"
    : stages[round?.phase] || "Featured challenge";
  byId("featured-title").textContent = round?.question || "No challenge yet";
  byId("featured-settings").textContent = [round?.robotLabel, round?.policyLabel,
    round?.duration ? `${round.duration / 60} min` : null].filter(Boolean).join(" · ") ||
    (neverOpened ? "A player can choose the robot, runner, and time limit to open betting." : "");
  byId("featured-pot").hidden = !round || neverOpened;
  const yes = round?.totals.yes ?? 0, no = round?.totals.no ?? 0;
  byId("featured-yes").textContent = yes;
  byId("featured-no").textContent = no;
  byId("featured-split").value = yes + no ? yes / (yes + no) : 0;
  byId("featured-form").hidden = !ready;
  byId("featured-configure").hidden = !neverOpened;
  byId("featured-configure").textContent = game.player ? "Choose run settings" : "Join to set up this bet";
  if (round?.side) selectedSide = round.side;
  for (const side of ["yes", "no"]) {
    const pick = byId(`pick-${side}`);
    pick.setAttribute("aria-pressed", String(selectedSide === side));
    pick.disabled = Boolean(round?.side && side !== round.side);
  }
  const balance = game.player?.balance ?? 100;
  byId("featured-chips").max = Math.max(1, balance);
  byId("place-bet").disabled = betting || balance === 0;
  byId("place-bet").textContent = !game.player ? "Join to bet" : round?.stake ? "Add chips" : "Place bet";
  byId("featured-position").textContent = round?.stake ? `${round.stake} chips on ${round.side === "yes" ? "Yes" : "No"}.` : "";
  byId("featured-position").hidden = !round?.stake;
}

function cameraStatus(state, text) {
  const status = byId("camera-status");
  if (status.dataset.state === state && status.textContent === text) return;
  status.dataset.state = state;
  status.textContent = text;
}

function renderTable(table) {
  const seats = table?.seats ?? [];
  const occupied = table?.count ?? 0;
  const waiting = occupied < 2;
  byId("table-status").textContent = waiting ? "Waiting for players" : `${occupied} seated`;
  byId("table-status").dataset.waiting = String(waiting);
  const seat = member => {
    const portrait = Number.isInteger(member.portrait) && member.portrait >= 0 && member.portrait < 9 ? member.portrait : 0;
    const reaction = Object.hasOwn(reactionLabels, member.reaction) ? reactionLabels[member.reaction] : "";
    const name = member.name ?? `Seat ${member.number}`;
    return `<li class="seat ${member.mine ? "seat-you" : ""}"${reaction ? ` data-reacted-at="${escaped(member.reactedAt)}"` : ""}>
      <span class="seat-avatar" data-portrait="${portrait}" aria-hidden="true">${reaction ? `<span class="seat-reaction">${reaction}</span>` : ""}</span>
      <span class="seat-label"><span class="seat-name">${escaped(name)}${member.mine ? ' <span class="seat-me">(you)</span>' : ""}${member.demo ? ' <span class="seat-demo">Demo</span>' : ""}</span>
      <span class="seat-chips">${chipNumber.format(member.chips)} chips</span></span></li>`;
  };
  const others = seats.filter(member => !member.mine);
  const flankCount = others.length > 1 ? 2 : 0;
  const across = others.slice(flankCount);
  const half = Math.ceil(across.length / 2);
  const near = seats.filter(member => member.mine).concat(across.slice(half));
  const rails = {
    "far-seats": across.slice(0, half).map(seat).join(""),
    "left-seats": flankCount ? seat(others[0]) : "",
    "right-seats": flankCount ? seat(others[1]) : "",
    "near-seats": near.map(seat).join("")
  };
  byId("seats-across").hidden = seats.length === 0;
  byId("table-reactions").hidden = !game.player;
  byId("watch-table").dataset.lateral = String(flankCount > 0);
  for (const [id, html] of Object.entries(rails)) {
    const rail = byId(id);
    rail.hidden = !html;
    if (rail.innerHTML !== html) rail.innerHTML = html;
  }
  const latest = seats.reduce((latest, seat) => seat.reactedAt > (latest?.reactedAt ?? 0) ? seat : latest, null);
  if (latest?.reactedAt > lastAnnouncedReaction && Object.hasOwn(reactionLabels, latest.reaction)) {
    lastAnnouncedReaction = latest.reactedAt;
    byId("reaction-status").textContent = `${latest.mine ? "You" : latest.name} ${reactionLabels[latest.reaction].toLowerCase()}.`;
  }
}

function stopObserver() {
  observerStarted = 0;
  lastMediaTime = -1;
  observerHls?.destroy();
  observerHls = null;
  observerVideo.pause();
  observerVideo.removeAttribute("src");
  observerVideo.load();
}

function reconnectObserver() {
  stopObserver();
  observerNextStart = Date.now() + 3500;
}

function startObserver(stream) {
  observerStarted = Date.now();
  const source = new URL(stream.path, "https://playground.blupe.io").href;
  if (window.Hls?.isSupported()) {
    const client = new window.Hls({ enableWorker: false, lowLatencyMode: true, liveSyncDuration: 1,
      liveMaxLatencyDuration: 4, maxBufferLength: 6, backBufferLength: 0 });
    observerHls = client;
    client.on(window.Hls.Events.ERROR, (_, data) => {
      if (observerHls === client && data.fatal) reconnectObserver();
    });
    client.loadSource(source);
    client.attachMedia(observerVideo);
  } else if (observerVideo.canPlayType("application/vnd.apple.mpegurl")) {
    observerVideo.src = source;
  } else {
    observerStarted = 0;
    observerNextStart = Infinity;
  }
}

function paintObserver() {
  const stream = observerStreams[cameraRobot];
  const { videoWidth: width, videoHeight: height, currentTime } = observerVideo;
  if (!stream || !observerStarted || !width || !height || currentTime === lastMediaTime || observerVideo.readyState < 2) return;
  // Playground's 2560×1080 atlas stores the room-facing Observer at (0,0) in a 1920×1080 tile.
  if (stream.atlas && (width !== 2560 || height !== 1080)) return;
  const viewWidth = stream.atlas ? 1920 : width;
  if (observerFrame.width !== viewWidth || observerFrame.height !== height) {
    observerFrame.width = viewWidth;
    observerFrame.height = height;
  }
  observerFrame.getContext("2d", { alpha: false }).drawImage(observerVideo, 0, 0, viewWidth, height, 0, 0, viewWidth, height);
  lastMediaTime = currentTime;
  observerLastFrame = Date.now();
  observerFrame.hidden = false;
  byId("room-feed").hidden = true;
  byId("camera-empty").hidden = true;
  cameraStatus("live", "Observer view · Live");
}

function chooseCamera(robot) {
  if (cameraRobot === robot?.id) return;
  cameraRobot = robot?.id;
  stopObserver();
  observerLastFrame = 0;
  observerNextStart = 0;
  observerFrame.hidden = true;
  const image = byId("room-feed");
  if (cameraImage) URL.revokeObjectURL(cameraImage);
  cameraImage = null;
  image.removeAttribute("src");
  image.hidden = true;
  byId("camera-empty").hidden = false;
  byId("camera-empty").textContent = robot ? "Connecting to the Observer camera…" : "No Observer camera available.";
  byId("camera-station").textContent = robot?.label ?? "";
  cameraStatus("waiting", robot ? "Observer view · Connecting" : "Observer unavailable");
  nextCameraCheck = 0;
}

async function updateCamera() {
  if (!cameraRobot || document.hidden) return;
  const now = Date.now();
  const stream = observerStreams[cameraRobot];
  if (stream && !observerStarted && now >= observerNextStart) startObserver(stream);
  if (observerStarted && now - Math.max(observerStarted, observerLastFrame) > 14_000) reconnectObserver();
  if (observerLastFrame && now - observerLastFrame < 3000 ||
      observerStarted && now - observerStarted < 5000 || cameraPending || now < nextCameraCheck) return;
  const robot = cameraRobot;
  cameraPending = true;
  try {
    const response = await fetch(`/api/camera?robot=${encodeURIComponent(robot)}`, { signal: AbortSignal.timeout(9000) });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/jpeg")) throw Error("No camera signal");
    const image = await response.blob();
    if (cameraRobot !== robot || Date.now() - observerLastFrame < 3000) return;
    const nextImage = URL.createObjectURL(image);
    byId("room-feed").src = nextImage;
    byId("room-feed").hidden = false;
    observerFrame.hidden = true;
    byId("camera-empty").hidden = true;
    if (cameraImage) URL.revokeObjectURL(cameraImage);
    cameraImage = nextImage;
    cameraStatus("live", "Observer view · Live snapshot");
    nextCameraCheck = Date.now() + 1100;
  } catch {
    if (cameraRobot !== robot || Date.now() - observerLastFrame < 3000) return;
    const hasFrame = cameraImage || observerLastFrame;
    cameraStatus("waiting", hasFrame ? "Observer view · Reconnecting (last frame)" : "Observer unavailable");
    if (!hasFrame) byId("camera-empty").textContent = "Waiting for the Observer camera…";
    nextCameraCheck = Date.now() + 3500;
  } finally {
    cameraPending = false;
  }
}

function render() {
  const key = JSON.stringify({ ...game, now: 0 });
  if (key === lastProjection) return;
  lastProjection = key;
  const active = game.rounds.find(round => activePhases.has(round.phase));
  const queued = game.rounds.filter(round => round.qualified).sort((left, right) => left.rank - right.rank);
  const proposals = game.rounds.filter(round => round.phase === "open" && !round.qualified);
  const history = game.rounds.filter(round => round.phase === "settled" || round.phase === "canceled").reverse();
  byId("join").hidden = Boolean(game.player);
  byId("new-proposal").hidden = !game.player;
  byId("suggest").hidden = !game.player || queued.length > 0;
  byId("balance").textContent = game.player ? chipNumber.format(game.player.balance) + " chips" : "";
  renderTable(game.table);
  byId("connection").textContent = !game.ready ? "BluPe hardware connection is awaiting configuration."
    : game.launchOptions?.rosterStatus !== "live" ? "Robot list temporarily unavailable." : "";
  renderFeatured(active ?? queued[0] ?? proposals.find(round => !round.needsSettings) ?? proposals[0]);
  const robots = game.launchOptions?.robots ?? [];
  const selected = robots.find(robot => robot.id === featured?.robotId);
  const defaultCamera = robots.find(robot => robot.connected) ?? selected ?? robots[0];
  chooseCamera(selected && (active || selected.connected) ? selected : defaultCamera);
  const arenaKey = JSON.stringify(active ?? null);
  byId("active-arena").hidden = !active;
  if (byId("arena").dataset.current !== arenaKey) {
    byId("arena").innerHTML = active ? activeCard(active) : "";
    byId("arena").dataset.current = arenaKey;
  }
  byId("queue").innerHTML = queued.map(round => roundCard(round, true, active)).join("") ||
    '<p class="placeholder">Challenges with chips on both sides appear here.</p>';
  byId("proposals").innerHTML = proposals.map(round => roundCard(round, false, active)).join("") ||
    '<p class="placeholder">No open proposals.</p>';
  byId("history").innerHTML = history.map(round => `<article class="card"><h3>${escaped(round.question)}</h3>
    <p>${round.final ? "Final: " + round.final.toUpperCase() : "Canceled"} · ${escaped(round.message || round.reason || "")}</p>
    ${launchSettings(round)}
    ${round.runner ? `<p>${[round.runner,round.approach,round.station,round.episodeId].filter(Boolean).map(escaped).join(" · ")}</p>` : ""}
    ${round.verdict ? `<p>Gemini: ${escaped(round.verdict)}${round.override ? " · Override " + (round.veto ? "blocked" : "accepted") : ""}</p>` : ""}
    ${round.paid ? `<p>Your payout: ${round.paid} chips</p>` : ""}
    ${round.video ? `<a class="link" href="${escaped(round.video)}" target="_blank" rel="noopener">Watch replay</a>` : ""}</article>`).join("") ||
    '<p class="placeholder">Completed runs and replays will appear here.</p>';
  tick();
}

function tick() {
  if (!game) return;
  const active = game.rounds.find(round => activePhases.has(round.phase));
  const timer = byId("timer");
  if (timer && active?.reviewEnds) timer.textContent = Math.max(0, Math.ceil((active.reviewEnds - (Date.now() + serverOffset)) / 1000)) + " seconds";
  updateCamera();
}

function fillSelect(select, items, placeholder) {
  const previous = select.value;
  const firstLoad = !select.options.length;
  const prompt = new Option(placeholder, "");
  prompt.disabled = true;
  select.replaceChildren(prompt);
  for (const item of items) {
    const label = item.label || item.id;
    const suffix = item.connected === false ? " (offline)" : item.requiresKey ? " (API key at launch)" : "";
    select.add(new Option(label + suffix, item.id));
  }
  select.disabled = items.length === 0;
  if (items.some(item => item.id === previous)) select.value = previous;
  else select.value = firstLoad ? items.find(item => item.connected === true)?.id || items[0]?.id || "" : "";
}

function updateProposalSubmit() {
  const robot = byId("proposal-robot");
  const policy = byId("proposal-policy");
  byId("post-proposal").disabled = submittingProposal || robot.disabled || policy.disabled || !robot.value || !policy.value;
}

function updateProposalDuration() {
  const launchOptions = game?.launchOptions;
  const policy = launchOptions?.policies.find(item => item.id === byId("proposal-policy").value);
  const bounds = launchOptions?.duration;
  if (!bounds) return;
  const duration = byId("proposal-duration");
  const min = bounds.min / 60;
  const max = (policy?.maxDuration ?? bounds.max) / 60;
  const defaultMinutes = Math.max(min, Math.min(max, (policy?.defaultDuration ?? bounds.default) / 60));
  duration.min = min;
  duration.max = max;
  duration.step = (bounds.step ?? 60) / 60;
  if (!duration.value || duration.valueAsNumber < min || duration.valueAsNumber > max || duration.value === duration.defaultValue) {
    duration.value = defaultMinutes;
  }
  duration.defaultValue = defaultMinutes;
}

function updateProposalPolicies() {
  const launchOptions = game?.launchOptions;
  const robots = launchOptions?.robots ?? [];
  const robot = robots.find(item => item.id === byId("proposal-robot").value);
  const policies = (launchOptions?.policies ?? []).filter(policy => !policy.robotIds || policy.robotIds.includes(robot?.id));
  fillSelect(byId("proposal-policy"), policies, "Choose a runner");
  const status = byId("launch-option-status");
  status.textContent = !launchOptions ? "Robot and runner options are unavailable."
    : !robots.length ? "No BluPe robots are available to select."
    : robot && !policies.length ? "No runners are available for the selected robot."
    : robot?.connected === false ? "This robot is offline. You can post the proposal and launch when it reconnects."
    : "";
  status.hidden = !status.textContent;
  updateProposalDuration();
  updateProposalSubmit();
}

function renderLaunchOptions(launchOptions) {
  const key = JSON.stringify(launchOptions ?? null);
  if (key === lastLaunchOptions) return;
  lastLaunchOptions = key;
  fillSelect(byId("proposal-robot"), launchOptions?.robots ?? [], "Choose a robot");
  updateProposalPolicies();
}

async function load(forced = false) {
  if (refreshing && !forced) return;
  refreshing = true;
  try {
    const response = await fetch("/api/game");
    const data = await response.json();
    if (!response.ok) throw Error(data.error);
    game = data;
    serverOffset = data.now - Date.now();
    if (!byId("tasks").options.length) {
      for (const task of data.tasks) byId("tasks").add(new Option(task.label, task.id));
    }
    renderLaunchOptions(data.launchOptions);
    render();
  } catch (error) { message(error.message); }
  finally { refreshing = false; }
}

function submitForm(id, action, dialog) {
  byId(id).addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.submitter;
    const isProposal = action === "propose";
    if (isProposal) {
      if (byId("post-proposal").disabled) return;
      submittingProposal = true;
      byId("proposal-error").hidden = true;
    }
    submit.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(event.currentTarget));
      if (isProposal) {
        data.duration = Number(data.durationMinutes) * 60;
        delete data.durationMinutes;
        if (configuringRound) data.round = configuringRound;
      }
      await ask(isProposal && configuringRound ? "configure" : action, data);
      byId(dialog).close();
      message("");
    } catch (error) {
      if (isProposal) {
        byId("proposal-error").textContent = error.message;
        byId("proposal-error").hidden = false;
      } else { message(error.message); byId(dialog).close(); }
    } finally {
      if (isProposal) {
        submittingProposal = false;
        updateProposalSubmit();
      } else submit.disabled = false;
    }
  });
}

byId("join").onclick = () => byId("join-dialog").showModal();
function showProposal(round) {
  configuringRound = round?.id ?? null;
  byId("proposal-title").textContent = round ? "Choose run settings" : "Propose a challenge";
  byId("proposal-summary").textContent = round?.question ?? "";
  byId("proposal-summary").hidden = !round;
  byId("proposal-details").hidden = Boolean(round);
  byId("proposal-details").disabled = Boolean(round);
  byId("proposal-error").hidden = true;
  byId("post-proposal").textContent = round ? "Open betting" : "Post proposal";
  byId("proposal-dialog").showModal();
}
byId("new-proposal").onclick = () => showProposal();
byId("featured-configure").onclick = () => {
  if (game.player) showProposal(featured);
  else byId("join-dialog").showModal();
};
byId("table-reactions").addEventListener("click", async event => {
  const button = event.target.closest("button[data-reaction-button]");
  if (!button || !game?.player) return;
  button.disabled = true;
  try { await ask("react", { reaction: button.dataset.reactionButton }); message(""); }
  catch (error) { message(error.message); }
  finally { button.disabled = false; }
});
for (const side of ["yes", "no"]) {
  byId(`pick-${side}`).onclick = () => {
    selectedSide = side;
    showBetError("");
    renderFeatured(featured);
  };
}
byId("featured-form").addEventListener("submit", async event => {
  event.preventDefault();
  const round = featured;
  if (!round || round.phase !== "open" || round.needsSettings || betting) return;
  if (!game.player) { byId("join-dialog").showModal(); return; }
  if (!selectedSide) {
    showBetError("Pick Yes or No to place a bet.");
    byId("pick-yes").focus();
    return;
  }
  betting = true;
  showBetError("");
  renderFeatured(round);
  try {
    await ask("bet", { round: round.id, side: selectedSide, amount: byId("featured-chips").valueAsNumber });
    if (featured?.id === round.id && game.player.balance > 0) {
      const chips = byId("featured-chips");
      chips.value = Math.min(chips.valueAsNumber, game.player.balance);
    }
  } catch (error) {
    if (featured?.id === round.id) showBetError(error.message);
    else message(error.message);
  } finally {
    betting = false;
    renderFeatured(featured);
  }
});
byId("expand-camera").hidden = !document.fullscreenEnabled;
byId("expand-camera").onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await byId("camera").requestFullscreen();
  } catch (error) { message(error.message); }
};
document.addEventListener("fullscreenchange", () => {
  byId("expand-camera").textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});
observerVideo.addEventListener("loadedmetadata", () => observerVideo.play().catch(() => {}));
observerVideo.addEventListener("error", () => { if (observerStarted) reconnectObserver(); });
if (typeof observerVideo.requestVideoFrameCallback === "function") {
  const nextFrame = () => { paintObserver(); observerVideo.requestVideoFrameCallback(nextFrame); };
  observerVideo.requestVideoFrameCallback(nextFrame);
} else {
  observerVideo.addEventListener("timeupdate", paintObserver);
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && observerStarted) stopObserver();
});
byId("suggest").onclick = async () => {
  byId("suggest").disabled = true;
  try { await ask("suggest"); message(""); }
  catch (error) { message(error.message); }
  finally { byId("suggest").disabled = false; }
};
submitForm("join-form", "join", "join-dialog");
submitForm("proposal-form", "propose", "proposal-dialog");
byId("proposal-robot").addEventListener("change", updateProposalPolicies);
byId("proposal-policy").addEventListener("change", () => {
  updateProposalDuration();
  updateProposalSubmit();
});

function promptForRunnerKey(round) {
  pendingKeyRound = round;
  byId("runner-api-key").value = "";
  byId("runner-key-error").hidden = true;
  byId("runner-key-dialog").showModal();
}

byId("runner-key-dialog").addEventListener("close", () => {
  pendingKeyRound = null;
  byId("runner-api-key").value = "";
});
byId("runner-key-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (!pendingKeyRound) return;
  const submit = event.submitter;
  const input = byId("runner-api-key");
  const data = { round: pendingKeyRound, providerKey: input.value };
  input.value = "";
  submit.disabled = true;
  byId("runner-key-error").hidden = true;
  try {
    await ask("start", data);
    byId("runner-key-dialog").close();
    message("");
  } catch (error) {
    byId("runner-key-error").textContent = error.message;
    byId("runner-key-error").hidden = false;
  } finally {
    submit.disabled = false;
  }
});
document.addEventListener("input", event => {
  const input = event.target;
  if (input.dataset.chips) amount.set(input.dataset.chips, input.value);
});
document.addEventListener("click", async event => {
  const target = event.target.closest("button[data-action],button[data-close]");
  if (!target) return;
  if (target.dataset.close) { byId(target.dataset.close).close(); return; }
  const { action, round } = target.dataset;
  const selectedRound = game.rounds.find(item => item.id === round);
  if (action === "configure" && selectedRound?.needsSettings) { showProposal(selectedRound); return; }
  if (action === "start" && selectedRound?.requiresKey) { promptForRunnerKey(round); return; }
  const data = { round };
  if (action === "yes" || action === "no") Object.assign(data, { side:action, amount:Number(amount.get(round) ?? 5) });
  target.disabled = true;
  try { await ask(data.side ? "bet" : action, data); message(""); }
  catch (error) { message(error.message); }
  finally { target.disabled = false; }
});
load();
setInterval(load, 2500);
setInterval(tick, 250);
