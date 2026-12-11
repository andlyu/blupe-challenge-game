import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readFileSync } from "node:fs";

execFileSync(process.execPath, ["game/build.mjs"]);
const worker = (await import("../dist/server/index.js")).default;
const migrations = ["0000_challenge_game.sql", "0001_table_presence.sql", "0002_table_reactions.sql"].map(file =>
  readFileSync(new URL(`../drizzle/${file}`, import.meta.url), "utf8"));
const origin = "https://example.test";
const samplePrompt = "Pick up the block.\nLeave it upright inside the tray.";

function start() {
  const sqlite = new DatabaseSync(":memory:");
  for (const migration of migrations) sqlite.exec(migration);
  const env = { DB: { prepare(sql) {
    const statement = sqlite.prepare(sql);
    return {
      first: async () => statement.get(),
      bind: (...args) => ({ run: async () => ({ meta: statement.run(...args) }), all: async () => ({ results: statement.all(...args) }) })
    };
  } } };
  async function request(cookie, input, requestOrigin = origin) {
    const pending = [];
    const headers = { Origin: requestOrigin, ...(cookie ? { Cookie: cookie } : {}) };
    if (input) headers["Content-Type"] = "application/json";
    const response = await worker.fetch(new Request(origin + "/api/game", {
      headers, method: input ? "POST" : "GET", body: input ? JSON.stringify({ id: crypto.randomUUID(), ...input }) : undefined
    }), env, { waitUntil: promise => pending.push(promise) });
    await Promise.all(pending);
    return { response, data: await response.json() };
  }
  async function player(name) {
    const { response } = await request(null, { action: "join", name, email: name + "@example.test" });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  }
  async function round(cookie) {
    const { response } = await request(cookie, { action: "propose", prompt: samplePrompt, modelId: "astra", robotId: "yam-1", duration: 300 });
    assert.equal(response.status, 200);
    return (await request(cookie)).data.rounds.at(-1).id;
  }
  async function bet(cookie, round, side, amount) {
    const { response } = await request(cookie, { action: "bet", round, side, amount });
    assert.equal(response.status, 200);
  }
  function inject(edit) {
    const row = sqlite.prepare("SELECT state FROM game_room WHERE id = 1").get();
    const state = JSON.parse(row.state);
    edit(state);
    sqlite.prepare("UPDATE game_room SET revision = revision + 1, state = ? WHERE id = 1").run(JSON.stringify(state));
  }
  return { request, player, round, bet, inject, env, sqlite };
}

test("demo characters fill a waiting table and public seats show chips without player names", async () => {
  const { request, player, sqlite } = start();
  const waiting = (await request()).data.table;
  assert.equal(waiting.count, 0);
  assert.deepEqual(waiting.seats.map(({ name, chips, demo }) => [name, chips, demo]), [
    ["Pixel", 100, true], ["Scout", 100, true], ["Comet", 100, true]
  ]);
  const one = await player("One");
  const firstSeat = { number: 1, portrait: 0, chips: 100 };
  const secondSeat = { number: 2, portrait: 1, chips: 100 };
  const solo = { count: 1, seats: [{ ...firstSeat, name: "One", mine: true }, ...waiting.seats] };
  assert.deepEqual((await request(one)).data.table, solo);
  const two = await player("Two");
  assert.deepEqual((await request(two)).data.table, { count: 2, seats: [{ ...firstSeat, name: "One", mine: false }, { ...secondSeat, name: "Two", mine: true }] });
  assert.deepEqual((await request(one)).data.table, { count: 2, seats: [{ ...firstSeat, name: "One", mine: true }, { ...secondSeat, name: "Two", mine: false }] });
  assert.deepEqual((await request()).data.table, { count: 2, seats: [firstSeat, secondSeat] });
  assert.equal(JSON.parse(sqlite.prepare("SELECT state FROM game_room WHERE id = 1").get().state).players.length, 2);
  sqlite.prepare("UPDATE table_presence SET last_seen = ?").run(Date.now() - 46_000);
  assert.deepEqual((await request(one)).data.table, solo);
});

test("seat reactions reach joined players, expire, and stay out of the anonymous view", async () => {
  const { request, player, sqlite } = start();
  const one = await player("One");
  const two = await player("Two");
  assert.equal((await request(null, { action: "react", reaction: "wave" })).response.status, 401);
  assert.equal((await request(one, { action: "react", reaction: "other" })).response.status, 400);
  assert.equal((await request(one, { action: "react", reaction: "wave" })).response.status, 200);
  const seat = (await request(two)).data.table.seats.find(member => member.name === "One");
  assert.ok(seat.reactedAt > Date.now() - 8000);
  assert.equal(seat.reaction, "wave");
  assert.equal(seat.mine, false);
  assert.equal((await request(one, { action: "react", reaction: "cheer" })).response.status, 429);
  assert.ok((await request()).data.table.seats.every(seat => seat.reaction === undefined && seat.name === undefined));
  sqlite.prepare("UPDATE table_presence SET reacted_at = ? WHERE reaction = 'wave'").run(Date.now() - 9000);
  assert.equal((await request(two)).data.table.seats.find(member => member.name === "One").reaction, undefined);
  assert.equal((await request(one, { action: "react", reaction: "cheer" })).response.status, 200);
});

test("anonymous read, player grant, two-sided qualification, removal and hardware boundary", async () => {
  const { request, player, round, bet } = start();
  assert.equal((await request()).data.player, null);
  const one = await player("One");
  const two = await player("Two");
  assert.equal((await request(one)).data.player.balance, 100);
  assert.equal((await request(two, { action: "join", name: "Two", email: "two@example.test" })).response.status, 200);
  await request(two);
  const first = await round(one);
  await bet(one, first, "yes", 10);
  assert.equal((await request()).data.rounds[0].qualified, false);
  await bet(two, first, "no", 20);
  const publicRoom = (await request()).data;
  assert.equal(publicRoom.rounds[0].qualified, true);
  assert.deepEqual(publicRoom.table.seats.map(seat => seat.chips), [90, 80]);
  assert.ok(!JSON.stringify(publicRoom).includes("@example.test"));
  assert.equal((await request(one, { action: "start", round: first })).response.status, 503);
  const result = await request(two, { action: "remove", round: first });
  assert.equal(result.response.status, 200);
  assert.equal((await request(one)).data.player.balance, 100);
  assert.equal((await request(two)).data.player.balance, 100);
  assert.deepEqual((await request()).data.table.seats.map(seat => seat.chips), [100, 100]);
});

test("an unblocked override settles Yes and conserves the pot", async () => {
  const { request, player, round, bet, inject } = start();
  const one = await player("One");
  const two = await player("Two");
  const first = await round(one);
  await bet(one, first, "yes", 12);
  await bet(two, first, "no", 6);
  inject(state => Object.assign(state.rounds[0], { phase: "review", verdict: "unclear", reviewEnds: Date.now() + 5000 }));
  assert.equal((await request(one, { action: "override", round: first })).response.status, 200);
  const review = (await request()).data.rounds[0];
  assert.equal(review.override.side, "yes");
  assert.ok(review.reviewEnds > Date.now() + 25_000);
  inject(state => { state.rounds[0].reviewEnds = Date.now() - 1; });
  await request();
  assert.equal((await request(two, { action: "veto", round: first })).response.status, 400);
  assert.equal((await request(one)).data.rounds[0].final, "yes");
  assert.equal((await request(one)).data.player.balance, 106);
  assert.equal((await request(two)).data.player.balance, 94);
  assert.equal((await request(one)).data.player.balance, 106);
  assert.deepEqual((await request()).data.table.seats.map(seat => seat.chips), [106, 94]);
});

test("one veto keeps an Unclear ruling a win for No", async () => {
  const { request, player, round, bet, inject } = start();
  const one = await player("One");
  const two = await player("Two");
  const first = await round(one);
  await bet(one, first, "yes", 10);
  await bet(two, first, "no", 15);
  inject(state => Object.assign(state.rounds[0], { phase: "review", verdict: "unclear", reviewEnds: Date.now() + 5000 }));
  assert.equal((await request(one, { action: "override", round: first })).response.status, 200);
  assert.equal((await request(one, { action: "veto", round: first })).response.status, 400);
  assert.equal((await request(two, { action: "veto", round: first })).response.status, 200);
  inject(state => { state.rounds[0].reviewEnds = Date.now() - 1; });
  await request();
  assert.equal((await request(one)).data.rounds[0].final, "no");
  assert.equal((await request(two)).data.player.balance, 110);
  assert.equal((await request(one)).data.player.balance, 90);
});

test("simultaneous retries with the same bet ID spend chips once", async () => {
  const { request, player, round } = start();
  const one = await player("One");
  const first = await round(one);
  const input = { action: "bet", id: crypto.randomUUID(), round: first, side: "yes", amount: 35 };
  const responses = await Promise.all([request(one, input), request(one, input)]);
  assert.deepEqual(responses.map(({ response }) => response.status), [200, 200]);
  const { data } = await request(one);
  assert.equal(data.player.balance, 65);
  assert.equal(data.rounds[0].totals.yes, 35);
});

test("an off-origin request cannot mutate a joined player's stake", async () => {
  const { request, player, round } = start();
  const one = await player("One");
  const first = await round(one);
  const response = await request(one, { action: "bet", round: first, side: "yes", amount: 10 }, "https://other.example.test");
  assert.equal(response.response.status, 403);
  const { data } = await request(one);
  assert.equal(data.player.balance, 100);
  assert.equal(data.rounds[0].totals.yes, 0);
});

test("runner session, archive fallback and live review use the matched attempt", async context => {
  const { request, player, round, bet, inject, env } = start();
  const one = await player("One");
  const two = await player("Two");
  const first = await round(one);
  await bet(one, first, "yes", 4);
  await bet(two, first, "no", 6);
  Object.assign(env, { BLUPE_RUNNER_ORIGIN: "https://runner.example.test", GEMINI_API_KEY: "fixture-key" });
  let phase = "running";
  let callsToRun = 0, archive = 0;
  context.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    assert.equal(init.redirect, "manual", "Outbound redirects require an explicit destination check");
    if (url.pathname === "/api/robots") return Response.json({ robots: [{ id: "yam-1", name: "YAM", hardware: "yam", connected: true }] });
    if (url.pathname === "/api/session") return Response.json({
      csrf: "fixture", simulation: false, robot_id: "yam-1", cameras: ["top"],
      controller_models: { astra: { available: true, provider: "openai", model: "gpt-6-astra" } }
    }, { headers: { "set-cookie": "visitor=fixture; Path=/" } });
    if (url.pathname === "/api/run") {
      callsToRun++;
      assert.equal(init.headers.get("Cookie"), "visitor=fixture");
      const payload = JSON.parse(init.body);
      assert.equal(payload.runner_name, "One");
      assert.equal(payload.email_run_video, false);
      assert.equal(payload.provider, "openai");
      assert.equal(payload.model, "gpt-6-astra");
      assert.equal(payload.executor, "controller");
      assert.equal(payload.controller_model, "astra");
      assert.equal(payload.run_duration_s, 300);
      assert.equal(payload.api_key, "");
      assert.equal(payload.prompt, samplePrompt);
      return Response.json({ status: "queued", attempt_id: "fixture-1" });
    }
    if (url.pathname === "/api/status" && !callsToRun) return Response.json({ status:"stopped", attempt_id:"prior-fixture" });
    if (url.pathname === "/api/status") return Response.json({ status: phase,
      attempt_id: "fixture-1", episode_id: "ep_fixture", provider: { display_name: "Fixture approach" } });
    if (url.pathname === "/api/past-runs") {
      if (url.searchParams.has("preview")) return Response.json({ runs: [] });
      archive++;
      return Response.json({ runs: [{ episode_id: "ep_fixture",
        video_url: "https://huggingface.co/datasets/andlyu/Public-YAM-runs/resolve/main/videos/ep_fixture.mp4" }] });
    }
    if (url.hostname === "huggingface.co") return new Response(new Uint8Array([0, 1]), {
      headers: { "content-type": "video/mp4", "content-length": "2" }
    });
    if (url.pathname.includes(":generateContent")) {
      const request = JSON.parse(init.body);
      const suggesting = request.generationConfig.responseFormat.text.schema.type === "array";
      if (!suggesting) assert.ok(request.contents[0].parts[0].text.includes(JSON.stringify({ task: samplePrompt })));
      return Response.json({ modelVersion: "gemini-3.8-flash", candidates: [{ finishReason: "STOP", content: {
        parts: [{ text: JSON.stringify(suggesting ? [] : { verdict: "yes", reason: "The fixture qualified.", evidence: "Test evidence at 00:01." }) }]
      } }] });
    }
    assert.fail("Unexpected fixture request " + url.pathname);
  });
  assert.equal((await request(one, { action: "start", round: first })).response.status, 200);
  const tick = async () => {
    inject(state => { state.rounds[0].nextCheck = 0; });
    await request();
  };
  await tick();
  phase = "complete";
  await tick();
  assert.equal((await request()).data.rounds[0].feed, undefined);
  await tick();
  inject(state => { state.rounds[0].nextCheck = 0; });
  const result = await request();
  assert.equal(result.data.rounds[0].phase, "review");
  assert.equal(result.data.rounds[0].verdict, "yes");
  assert.equal(result.data.rounds[0].approach, "Fixture approach");
  assert.equal(result.data.rounds[0].episodeId, "ep_fixture");
  assert.equal(result.data.rounds[0].duration, 300);
  assert.equal(callsToRun, 1);
  assert.equal(archive, 1);
});

test("a prompt and one of the three models open betting with optional robot and duration", async context => {
  const { request, player, env } = start();
  const one = await player("One");
  env.BLUPE_RUNNER_ORIGIN = "https://catalog.example.test";
  context.mock.method(globalThis, "fetch", async input => {
    const url = new URL(input);
    if (url.pathname === "/api/robots") return Response.json({robots:[
      { id:"yam-1", name:"YAM", hardware:"yam", connected:true },
      { id:"robot-ba8413962083809c", name:"Robo-house YAM", hardware:"", connected:false },
      { id:"fixture-sim", name:"Simulation", hardware:"simulation", connected:true }
    ]});
    assert.fail("Unexpected catalog action " + url.pathname);
  });
  const { data } = await request(one);
  assert.equal(data.launchOptions.rosterStatus, "live");
  assert.deepEqual(data.launchOptions.robots, [
    { id:"yam-1", label:"YAM", connected:true },
    { id:"robot-ba8413962083809c", label:"Robo-house YAM", connected:false }
  ]);
  assert.deepEqual(data.launchOptions.policies.map(({label}) => label), ["Dream-1", "Astra", "Gemini"]);
  const proposal = { action:"propose", prompt:samplePrompt, modelId:"dream-1" };
  assert.equal((await request(one, {...proposal,duration:660})).response.status, 400);
  assert.equal((await request(one, {...proposal,robotId:"fixture-sim"})).response.status, 400);
  assert.equal((await request(one, {...proposal,modelId:"claude-opus-5-5"})).response.status, 400);
  assert.equal((await request(one, {...proposal,prompt:" "})).response.status, 400);
  assert.equal((await request(one, proposal)).response.status, 200);
  const published = (await request()).data.rounds[0];
  assert.equal(published.prompt, samplePrompt);
  assert.equal(published.robotId, "yam-1");
  assert.equal(published.duration, 120);
  assert.equal(published.policyLabel, "Dream-1");
  assert.equal(published.needsSettings, false);
  assert.equal((await request(one, {...proposal,modelId:"gemini",robotId:"robot-ba8413962083809c",duration:600})).response.status, 200);
  assert.equal((await request()).data.rounds[1].policyLabel, "Gemini");
});

test("a runner error leaves station status unknown", async context => {
  const { request, env } = start();
  env.BLUPE_RUNNER_ORIGIN = "https://unavailable-catalog.example.test";
  context.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  const { data } = await request();
  assert.equal(data.launchOptions.rosterStatus, "http-403");
  assert.equal(data.launchOptions.robots.length, 2);
  assert.ok(data.launchOptions.robots.every(robot => robot.connected === null));
});

test("retired models leave the open board and refund stakes while past rounds retain their results", async () => {
  const { request, player, inject } = start();
  const one = await player("One");
  inject(state => {
    state.rounds = [
      { id: "draft", creator: "gemini", task: "tray", question: "Is the block in the tray?", phase: "open", bets: [] },
      { id: "staked", creator: "gemini", task: "upright", question: "Is the block upright?", phase: "open",
        bets: [{ playerId: state.players[0].id, side: "yes", amount: 2 }], launch: { policyLabel: "Original policy" } },
      { id: "prior", creator: "gemini", task: "upright", question: "Is the block upright?", phase: "settled",
        bets: [], final: "yes", launch: { policyLabel: "Original policy" } }
    ];
  });
  const staleBet = await request(one, { action: "bet", round: "staked", side: "yes", amount: 1 });
  assert.match(staleBet.data.error, /retired model/);
  const { data } = await request(one);
  assert.deepEqual(data.rounds.map(round => round.phase), ["canceled", "canceled", "settled"]);
  assert.equal(data.player.balance, 100);
  assert.equal(data.rounds[1].message, "Model retired. Stakes returned.");
  assert.equal(data.rounds[2].policyLabel, "Original policy");
  assert.equal(data.rounds[2].legacyRule, "Is the block upright?");
  assert.equal(data.rounds[2].final, "yes");
});

test("Gemini drafts challenges in an empty room without registering a spectator", async context => {
  const { request, env } = start();
  env.GEMINI_API_KEY = "fixture-key";
  let requests = 0;
  context.mock.method(globalThis, "fetch", async url => {
    assert.equal(new URL(url).hostname, "generativelanguage.googleapis.com");
    requests++;
    const suggestions = ["Place the block inside the tray.", "Leave the block upright in the tray.", "Place the block across the far corner of the tray."];
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(suggestions) }] } }] });
  });
  await request();
  const { data } = await request();
  assert.equal(requests, 1);
  assert.equal(data.player, null);
  assert.equal(data.rounds.length, 3);
  assert.equal(data.rounds[0].prompt, "Place the block inside the tray.");
  assert.deepEqual(data.rounds.map(round => round.policyLabel), ["Dream-1", "Astra", "Gemini"]);
  assert.ok(data.rounds.every(round => !round.needsSettings));
  assert.equal(data.rounds[0].qualified, false);
});

test("spectator stills use the station's dedicated Observer camera without a visitor session", async context => {
  const { env } = start();
  const upstream = "https://spectator.example.test";
  env.BLUPE_RUNNER_ORIGIN = upstream;
  const sessionApi = "https://yam-session-api.n5hthc3gj4cqy.us-east-1.cs.amazonlightsail.com";
  let frames = 0;
  const jpeg = new Uint8Array([255, 216, 255, 217]);
  context.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    if (url.origin === upstream) {
      assert.equal(url.pathname, "/api/robots");
      return Response.json({ robots: [{ id: "yam-1", hardware: "yam", connected: true }] });
    }
    assert.equal(url.origin, sessionApi);
    assert.equal(url.pathname, "/v1/robots/yam-1/cameras/observer.jpg");
    assert.equal(init.headers, undefined);
    frames++;
    return new Response(jpeg, { headers: { "content-type": "image/jpeg" } });
  });
  const camera = (robotId, method = "GET") => worker.fetch(new Request(`${origin}/api/camera?robot=${robotId}`, {
    method, headers: { Cookie: "blupe_game=private-player-cookie" }
  }), env, {});
  const results = await Promise.all([camera("yam-1"), camera("yam-1")]);
  for (const res of results) {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("set-cookie"), null);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), jpeg);
  }
  assert.equal(frames, 1);
  assert.equal((await camera("unlisted-robot")).status, 404);
  assert.equal((await camera("yam-1", "POST")).status, 405);
});
