async function sessionHash(token) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, "0")).join("");
}

async function playerSession(request) {
  const cookie = request.headers.get("cookie") || "";
  const match = /(?:^|;\s*)blupe_game=([a-f0-9-]{36})(?:;|$)/.exec(cookie);
  return match ? sessionHash(match[1]) : null;
}

const DEMO_SEATS = [
  { name: "Pixel", portrait: 3, chips: STARTING_CHIPS, demo: true },
  { name: "Scout", portrait: 5, chips: STARTING_CHIPS, demo: true },
  { name: "Comet", portrait: 7, chips: STARTING_CHIPS, demo: true }
];

async function tablePresence(db, player, state, now) {
  if (player) {
    await db.prepare(`INSERT INTO table_presence (player_id, last_seen) VALUES (?, ?)
      ON CONFLICT(player_id) DO UPDATE SET last_seen = excluded.last_seen WHERE last_seen <= ?`)
      .bind(player.id, now, now - 12_000).run();
  }
  const { results } = await db.prepare("SELECT player_id, reaction, reacted_at FROM table_presence WHERE last_seen > ?").bind(now - 45_000).all();
  const active = new Map(results.map(row => [row.player_id, row]));
  const seats = state.players.flatMap((member, index) => {
    if (!active.has(member.id)) return [];
    const seat = { number: index + 1, portrait: index % 9, chips: balance(state, member.id) };
    if (!player) return [seat];
    const { reaction, reacted_at: reactedAt } = active.get(member.id);
    return [{ ...seat, name: member.name, mine: member.id === player.id,
      ...(reactedAt > now - 8000 ? { reaction, reactedAt } : {}) }];
  });
  const count = seats.length;
  return { count, seats: count < 2 ? seats.concat(DEMO_SEATS) : seats };
}

const reply = (data, status = 200, headers = {}) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

async function react(db, player, reaction) {
  if (reaction !== "wave" && reaction !== "cheer") throw new GameError("Choose Wave or Cheer.");
  const now = Date.now();
  const result = await db.prepare(`INSERT INTO table_presence (player_id, last_seen, reaction, reacted_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET
      last_seen = MAX(last_seen, excluded.last_seen), reaction = excluded.reaction, reacted_at = excluded.reacted_at
      WHERE reacted_at IS NULL OR reacted_at <= ?`).bind(player.id, now, reaction, now, now - 1500).run();
  if (!result.meta.changes) throw new GameError("Give it a moment before reacting again.", 429);
  return reply({ ok: true });
}

function frontend(body, type) {
  return new Response(body, { headers: { "Content-Type": type,
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin",
    "Content-Security-Policy": "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net/npm/hls.js@1.6.16/dist/hls.light.min.js; connect-src 'self' https://playground.blupe.io; img-src 'self' blob:; media-src 'self' blob: https:; frame-ancestors 'none'; base-uri 'none'" } });
}

async function join(env, input, request, existing) {
  const name = textField(input.name, 32, "your name");
  const email = textField(input.email, 254, "your email").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new GameError("Enter a valid email address.");
  if (existing) return reply({ ok: true });
  const token = crypto.randomUUID();
  const hash = await sessionHash(token);
  await editRoom(env.DB, state => {
    if (state.players.some(player => player.email === email)) throw new GameError("That player has already joined on another session.", 409);
    state.players.push({ id: crypto.randomUUID(), email, name, hash });
    return true;
  });
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return reply({ ok: true }, 200, { "Set-Cookie": `blupe_game=${token}; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=2592000` });
}

async function mutation(request, env, hash) {
  if (request.headers.get("origin") !== new URL(request.url).origin ||
      request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new GameError("Submit from this game page.", 403);
  }
  const raw = await request.text();
  if (raw.length > 5000) throw new GameError("The request is too large.", 413);
  let input;
  try { input = JSON.parse(raw); } catch { throw new GameError("The request could not be read."); }
  if (!input || typeof input !== "object") throw new GameError("The request could not be read.");
  const { state } = await readRoom(env.DB);
  const player = hash ? state.players.find(member => member.hash === hash) : null;
  if (input.action === "join") return join(env, input, request, player);
  if (!player) throw new GameError("Join the game to do that.", 401);
  if (input.action === "react") return react(env.DB, player, input.reaction);
  const id = textField(input.id, 50, "a request ID");
  const duplicate = state.seen.includes(player.id + ":" + id);
  if (duplicate) return reply({ ok: true });
  if (input.action === "start" && !runnerReady(env)) throw new GameError("The physical BluPe runner is awaiting configuration.", 503);
  const pending = input.action === "start" ? state.rounds.find(round => round.id === input.round) : null;
  let providerKey;
  if (input.action === "start" && pending?.launch?.requiresKey) {
    providerKey = textField(input.providerKey, 4096, "a provider API key");
    if (providerKey.length < 8 || /\s/.test(providerKey)) throw new GameError("Enter a valid provider API key.");
  }
  if (input.action === "stop") {
    const round = state.rounds.find(item => item.id === input.round);
    if (!round?.remote || round.runnerId !== player.id || !REMOTE_ACTIVE.has(round.phase)) {
      throw new GameError("Only the player who started an active run can stop it.", 403);
    }
    await runnerRequest(env, "/api/stop", round.remote, {});
    await editRoom(env.DB, updated => {
      const current = updated.rounds.find(item => item.id === round.id);
      if (!current || !REMOTE_ACTIVE.has(current.phase)) return null;
      current.stopRequested = true;
      return true;
    });
    return reply({ ok: true });
  }
  const now = Date.now();
  const launch = ["propose", "configure"].includes(input.action)
    ? launchSelection(input, await launchCatalog(env, now)) : undefined;
  if (input.action === "suggest") {
    if (!env.GEMINI_API_KEY) throw new GameError("Gemini suggestions are awaiting configuration.", 503);
    if (!await fillSuggestions(env, now, await launchCatalog(env, now))) throw new GameError("Suggestions are already on the board or being prepared.", 409);
    return reply({ ok: true });
  }
  await editRoom(env.DB, updated => {
    const requestId = player.id + ":" + id;
    if (updated.seen.includes(requestId)) return null;
    finishReview(updated, now);
    change(updated, player, input, now, crypto.randomUUID(), launch);
    updated.seen.push(requestId);
    updated.seen = updated.seen.slice(-1500);
    return true;
  });
  if (input.action === "start") await advanceRound(env, Date.now(), { round: input.round, key: providerKey });
  return reply({ ok: true });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") return frontend(HTML, "text/html; charset=utf-8");
    if (request.method === "GET" && url.pathname === "/game.css") return frontend(CSS, "text/css; charset=utf-8");
    if (request.method === "GET" && url.pathname === "/game.js") return frontend(BROWSER, "text/javascript; charset=utf-8");
    if (request.method === "GET" && url.pathname === "/seat-characters.webp") {
      return new Response(Uint8Array.from(atob(CHARACTER_SHEET), char => char.charCodeAt(0)), { headers: {
        "Content-Type": "image/webp", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff"
      } });
    }
    if (!["/api/game", "/api/camera", "/api/feed"].includes(url.pathname)) return new Response("Not found", { status: 404 });
    try {
      if (url.pathname === "/api/camera") {
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET" } });
        return await spectatorFrame(env, url.searchParams.get("robot"));
      }
      if (url.pathname === "/api/feed" && request.method === "GET") {
        const { state } = await readRoom(env.DB);
        const round = state.rounds.find(item => item.id === url.searchParams.get("round"));
        if (!round?.feed || !round.remote || round.phase !== "running") return new Response(null, { status: 404 });
        const source = `${blupeOrigin(env)}/api/monitor/cameras/${encodeURIComponent(round.remote.camera)}`;
        const result = await fetch(source, { redirect: "manual", signal: AbortSignal.timeout(8_000),
          headers: { Cookie: round.remote.cookie, "X-Blupe-Robot": round.remote.robotId } });
        if (!result.ok || !result.headers.get("content-type")?.startsWith("image/")) return new Response(null, { status: 503 });
        return new Response(result.body, { headers: { "Content-Type": result.headers.get("content-type"), "Cache-Control": "no-store" } });
      }
      const hash = await playerSession(request);
      if (request.method === "GET") {
        let { state } = await readRoom(env.DB);
        let now = Date.now();
        const active = state.rounds.find(round => ACTIVE.has(round.phase));
        if (active?.phase === "judging" && active.nextCheck <= now) {
          await advanceRound(env, now);
          ({ state } = await readRoom(env.DB));
          now = Date.now();
        } else if (active) {
          ctx.waitUntil(advanceRound(env, now).catch(() => {}));
        }
        const options = await launchCatalog(env, now);
        state = await prepareOldSuggestions(env.DB, state, options);
        const player = hash ? state.players.find(member => member.hash === hash) : null;
        if (env.GEMINI_API_KEY && wantsSuggestions(state, now)) {
          ctx.waitUntil(fillSuggestions(env, now, options).catch(error => {
            console.error("Gemini challenge suggestions", error instanceof GameError ? "GameError" : error?.name);
          }));
        }
        const table = await tablePresence(env.DB, player, state, now);
        return reply({ ...projection(state, player, now, runnerReady(env), options), table });
      }
      if (request.method === "POST") return await mutation(request, env, hash);
      return reply({ error: "Method not allowed." }, 405);
    } catch (error) {
      if (error instanceof GameError) return reply({ error: error.message }, error.status);
      return reply({ error: "The game service is temporarily unavailable." }, 503);
    }
  }
};
