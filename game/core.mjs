const STARTING_CHIPS = 100;
const REVIEW_MS = 30_000;
const JUDGE_MODEL = "gemini-3.8-flash";
const ACTIVE = new Set(["starting", "queued", "preparing", "running", "recording", "judging", "review"]);
const LEGACY_PROMPTS = {
  tray: "Pick up the designated block and place it fully inside the tray. Leave the block there.",
  upright: "Pick up the designated block and place it upright and fully inside the tray. Leave it there.",
};
const empty = () => ({ players: [], rounds: [], payouts: [], seen: [] });

class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function textField(value, limit, label) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit || /[\x00-\x1f\x7f]/.test(value)) {
    throw new GameError(`Enter ${label} of 1–${limit} characters.`);
  }
  return value.trim();
}

function proposalPrompt(value) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw new GameError("Enter a robot prompt of 1–2,000 characters.");
  }
  return value.trim();
}

function promptFor(round) {
  return round.prompt ?? LEGACY_PROMPTS[round.task] ?? round.question;
}

function totals(round) {
  const sum = { yes: 0, no: 0 };
  for (const bet of round.bets) sum[bet.side] += bet.amount;
  return sum;
}

function qualifies(round) {
  const sum = totals(round);
  return round.phase === "open" && sum.yes > 0 && sum.no > 0;
}

function balance(state, playerId) {
  const won = state.payouts.filter(payout => payout.playerId === playerId).reduce((sum, payout) => sum + payout.amount, 0);
  const staked = state.rounds
    .filter(round => round.phase !== "canceled")
    .flatMap(round => round.bets.filter(bet => bet.playerId === playerId))
    .reduce((sum, bet) => sum + bet.amount, 0);
  return STARTING_CHIPS + won - staked;
}

function finishReview(state, now) {
  for (const round of state.rounds) {
    if (round.phase !== "review" || now < round.reviewEnds) continue;
    const defaultSide = round.verdict === "yes" ? "yes" : "no";
    round.final = round.override && !round.veto ? round.override.side : defaultSide;
    const pot = round.bets.reduce((sum, bet) => sum + bet.amount, 0);
    const winners = round.bets.filter(bet => bet.side === round.final);
    const weight = winners.reduce((sum, bet) => sum + bet.amount, 0);
    const shares = winners.map(bet => ({
      playerId: bet.playerId,
      amount: Math.floor(pot * bet.amount / weight),
      remainder: (pot * bet.amount) % weight
    }));
    shares.sort((a, b) => b.remainder - a.remainder || a.playerId.localeCompare(b.playerId));
    const remainder = pot - shares.reduce((sum, share) => sum + share.amount, 0);
    for (const [index, share] of shares.entries()) {
      state.payouts.push({ roundId: round.id, playerId: share.playerId, amount: share.amount + Number(index < remainder) });
    }
    round.phase = "settled";
  }
}

function newProposal(state, input, creator, id, now, launch) {
  const round = {
    id, creator, prompt: proposalPrompt(input.prompt), phase: "open", bets: [], launch,
    rank: Math.max(0, ...state.rounds.map(item => item.rank)) + 1, addedAt: now
  };
  state.rounds.push(round);
}

function change(state, player, input, now, id, launch) {
  if (input.action === "propose") {
    if (state.rounds.filter(round => round.creator === player.id).length >= 10) {
      throw new GameError("You’ve used your ten proposal slots.");
    }
    newProposal(state, input, player.id, id, now, launch);
    return;
  }
  const round = state.rounds.find(item => item.id === input.round);
  if (!round) throw new GameError("Challenge unavailable.", 404);
  if (input.action === "configure") {
    if (round.phase !== "open" || round.bets.length || round.launch) {
      throw new GameError("This proposal's run settings are already fixed.");
    }
    round.prompt = proposalPrompt(input.prompt ?? promptFor(round));
    round.launch = launch;
  } else if (input.action === "bet") {
    const amount = input.amount;
    if (round.phase !== "open" || !["yes", "no"].includes(input.side) || !Number.isSafeInteger(amount) || amount < 1) {
      throw new GameError("Choose a side and a whole number of chips on an open challenge.");
    }
    if (!round.launch) throw new GameError("Choose the run settings before betting.");
    if (balance(state, player.id) < amount) throw new GameError("You don’t have that many chips available.");
    const bet = round.bets.find(item => item.playerId === player.id);
    if (bet && bet.side !== input.side) throw new GameError("Your chips are already on the other side.");
    if (bet) bet.amount += amount;
    else round.bets.push({ playerId: player.id, amount, side: input.side });
  } else if (input.action === "remove") {
    if (round.phase !== "open") throw new GameError("Only pending challenges can be removed.");
    round.phase = "canceled";
    round.message = "Removed. Stakes returned.";
  } else if (input.action === "prioritize") {
    if (!qualifies(round)) throw new GameError("This challenge needs bets on both sides.");
    round.rank = Math.min(...state.rounds.map(item => item.rank)) - 1;
  } else if (input.action === "start") {
    if (!qualifies(round)) throw new GameError("This challenge needs bets on both sides.");
    if (!round.launch) throw new GameError("Create a new proposal with a robot, runner, and time limit.");
    if (state.rounds.some(item => ACTIVE.has(item.phase))) throw new GameError("Finish the active run first.");
    round.phase = "starting";
    round.runnerId = player.id;
    round.runnerName = player.name;
    round.requestedAt = now;
    round.nextCheck = now + 35_000;
  } else if (input.action === "override") {
    if (round.phase !== "review" || round.override || now >= round.reviewEnds) {
      throw new GameError("The override window has closed.");
    }
    round.override = { playerId: player.id, name: player.name, side: round.verdict === "yes" ? "no" : "yes" };
    round.reviewEnds = now + REVIEW_MS;
  } else if (input.action === "veto") {
    if (round.phase !== "review" || !round.override || round.veto || round.override.playerId === player.id || now >= round.reviewEnds) {
      throw new GameError("There’s no override you can block.");
    }
    round.veto = player.id;
  } else {
    throw new GameError("Unknown game action.");
  }
}

function projection(state, player, now, readiness, launchOptions) {
  return {
    now, ready: readiness, judge: JUDGE_MODEL, launchOptions,
    player: player ? { name: player.name, balance: balance(state, player.id) } : null,
    rounds: state.rounds.map(round => ({
      id: round.id, prompt: promptFor(round), legacyRule: round.prompt ? undefined : round.question,
      phase: round.phase, qualified: qualifies(round), rank: round.rank, totals: totals(round),
      robotId: round.launch?.robotId, robotLabel: round.launch?.robotLabel,
      policyId: round.launch?.policyId, policyLabel: round.launch?.policyLabel,
      requiresKey: round.launch?.requiresKey, duration: round.launch?.duration,
      needsSettings: round.phase === "open" && !round.launch && round.bets.length === 0,
      stake: player ? round.bets.find(bet => bet.playerId === player.id)?.amount ?? 0 : 0,
      side: player ? round.bets.find(bet => bet.playerId === player.id)?.side ?? null : null,
      runner: round.runnerName, approach: round.approach, station: round.station, episodeId: round.episodeId,
      video: round.video, feed: round.feed, message: round.message,
      verdict: round.verdict, reason: round.reason, evidence: round.evidence,
      judgeVersion: round.judgeVersion, reviewEnds: round.reviewEnds,
      canStop: Boolean(player && player.id === round.runnerId && round.remote && REMOTE_ACTIVE.has(round.phase)),
      override: round.override ? { name: round.override.name, side: round.override.side, mine: round.override.playerId === player?.id } : null,
      veto: Boolean(round.veto), final: round.final,
      paid: player ? state.payouts.find(payout => payout.roundId === round.id && payout.playerId === player.id)?.amount ?? 0 : 0
    }))
  };
}
