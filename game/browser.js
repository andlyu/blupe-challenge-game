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
const amount = new Map();
let feedTick = 0;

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

function roundCard(round, queue, active) {
  const actions = game.player && round.phase === "open";
  const stake = round.stake ? `<p>Your stake: ${round.stake} chips on ${round.side.toUpperCase()}</p>` : "";
  const choice = actions ? `<div class="controls">
    <input type="number" min="1" max="10000" step="1" aria-label="Chips to stake" data-chips="${escaped(round.id)}" value="${escaped(amount.get(round.id) ?? 5)}">
    ${button("yes", round.id, "Bet Yes", round.side === "no")}${button("no", round.id, "Bet No", round.side === "yes")}
    ${queue ? button("prioritize", round.id, "Move first", true) : ""}
    ${button("remove", round.id, "Remove", true)}
    ${queue && game.ready && !active ? button("start", round.id, "Run on BluPe") : ""}
    </div>` : "";
  return `<article class="card"><h3>${escaped(round.question)}</h3><p>${escaped(round.task)} · ${escaped(round.setup)} · ${round.duration}s run limit</p>
    <p class="tally">YES ${round.totals.yes} · NO ${round.totals.no} chips</p>${stake}${choice}</article>`;
}

function activeCard(round) {
  const media = round.video ? `<video controls preload="metadata" src="${escaped(round.video)}"></video>`
    : round.feed && round.phase === "running" ? '<img class="feed" id="live-feed" alt="Live BluPe arm camera">' : "";
  const result = round.verdict ? `<p><strong>Gemini: ${escaped(round.verdict.toUpperCase())}</strong> · ${escaped(round.reason)}</p>
    <p>${escaped(round.evidence)} · ${escaped(round.judgeVersion ?? game.judge)}</p>` : "";
  const review = round.phase === "review" ? `<p><strong id="timer"></strong> · ${round.override
    ? round.veto ? "Override blocked" : "Proposed result: " + round.override.side.toUpperCase()
    : "Default result: " + (round.verdict === "yes" ? "YES" : "NO")}</p>
    ${game.player && !round.override ? button("override", round.id, "Propose override") : ""}
    ${game.player && round.override && !round.override.mine && !round.veto ? button("veto", round.id, "Block override") : ""}` : "";
  return `<h3>${escaped(round.question)}</h3><p>${[stages[round.phase],round.runner,round.approach,round.station].filter(Boolean).map(escaped).join(" · ")}</p>
    <p>${escaped(round.message)}</p>${media}${result}${review}
    ${round.canStop ? button("stop", round.id, "Stop run", true) : ""}`;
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
  byId("balance").textContent = game.player ? game.player.balance + " chips" : "";
  byId("connection").textContent = game.ready ? "" : "BluPe hardware connection is awaiting configuration.";
  const arenaKey = JSON.stringify(active ?? null);
  if (byId("arena").dataset.current !== arenaKey) {
    byId("arena").innerHTML = active ? activeCard(active) : '<p class="placeholder">No run in progress.</p>';
    byId("arena").dataset.current = arenaKey;
    feedTick = 0;
  }
  byId("queue").innerHTML = queued.map(round => roundCard(round, true, active)).join("") ||
    '<p class="placeholder">Challenges with chips on both sides appear here.</p>';
  byId("proposals").innerHTML = proposals.map(round => roundCard(round, false, active)).join("") ||
    '<p class="placeholder">No open proposals.</p>';
  byId("history").innerHTML = history.map(round => `<article class="card"><h3>${escaped(round.question)}</h3>
    <p>${round.final ? "Final: " + round.final.toUpperCase() : "Canceled"} · ${escaped(round.message || round.reason || "")}</p>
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
  if (byId("live-feed") && active?.feed && Date.now() - feedTick > 1800) {
    byId("live-feed").src = active.feed + "&t=" + Date.now();
    feedTick = Date.now();
  }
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
    render();
  } catch (error) { message(error.message); }
  finally { refreshing = false; }
}

function submitForm(id, action, dialog) {
  byId(id).addEventListener("submit", async event => {
    event.preventDefault();
    const submit = event.submitter;
    submit.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(event.currentTarget));
      await ask(action, data);
      byId(dialog).close();
      message("");
    } catch (error) { message(error.message); byId(dialog).close(); }
    finally { submit.disabled = false; }
  });
}

byId("join").onclick = () => byId("join-dialog").showModal();
byId("new-proposal").onclick = () => byId("proposal-dialog").showModal();
byId("suggest").onclick = async () => {
  byId("suggest").disabled = true;
  try { await ask("suggest"); message(""); }
  catch (error) { message(error.message); }
  finally { byId("suggest").disabled = false; }
};
submitForm("join-form", "join", "join-dialog");
submitForm("proposal-form", "propose", "proposal-dialog");
document.addEventListener("input", event => {
  const input = event.target;
  if (input.dataset.chips) amount.set(input.dataset.chips, input.value);
});
document.addEventListener("click", async event => {
  const target = event.target.closest("button[data-action],button[data-close]");
  if (!target) return;
  if (target.dataset.close) { byId(target.dataset.close).close(); return; }
  const { action, round } = target.dataset;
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
