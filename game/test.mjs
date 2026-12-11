import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { readFileSync } from "node:fs";

execFileSync(process.execPath, ["game/build.mjs"]);
const worker = (await import("../dist/server/index.js")).default;
const migration = readFileSync(new URL("../drizzle/0000_challenge_game.sql", import.meta.url), "utf8");
const origin = "https://example.test";

function start() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const env = { DB: { prepare(sql) {
    const statement = sqlite.prepare(sql);
    return {
      first: async () => statement.get(),
      bind: (...args) => ({ run: async () => ({ meta: statement.run(...args) }) })
    };
  } } };
  async function request(cookie, input) {
    const pending = [];
    const headers = { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) };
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
    const { response } = await request(cookie, { action: "propose", task: "tray", setup: "A block next to a tray.", question: "Will the block end fully inside the tray?" });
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
  return { request, player, round, bet, inject };
}

test("anonymous read, player grant, two-sided qualification, removal and hardware boundary", async () => {
  const { request, player, round, bet } = start();
  assert.equal((await request()).data.player, null);
  const one = await player("One");
  const two = await player("Two");
  assert.equal((await request(one)).data.player.balance, 100);
  assert.equal((await request(two, { action: "join", name: "Two", email: "two@example.test" })).response.status, 200);
  const first = await round(one);
  await bet(one, first, "yes", 10);
  assert.equal((await request()).data.rounds[0].qualified, false);
  await bet(two, first, "no", 20);
  const publicRoom = (await request()).data;
  assert.equal(publicRoom.rounds[0].qualified, true);
  assert.ok(!JSON.stringify(publicRoom).includes("@example.test"));
  assert.equal((await request(one, { action: "start", round: first })).response.status, 503);
  const result = await request(two, { action: "remove", round: first });
  assert.equal(result.response.status, 200);
  assert.equal((await request(one)).data.player.balance, 100);
  assert.equal((await request(two)).data.player.balance, 100);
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
