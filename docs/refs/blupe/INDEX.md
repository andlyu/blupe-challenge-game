# BluPe and hosting references

Checked December 11, 2026.

- [BluPe Session and runner API](https://blupe.io/docs/robot-api/) documents the visitor cookie and CSRF token for the runner's session, Run, status and Stop operations. The configured server owns the policy and waypoint validation. Compare against the upstream `RunnerPolicyClient` implementation and the host's matching runner checkout before deployment.
- [Playground camera handler](https://github.com/andlyu/blupe-remote-bots/blob/main/codex-runner/playground.py) and [browser example](https://github.com/andlyu/blupe-remote-bots/blob/main/codex-runner/static/hosted.js) define the visitor camera flow. `POST /api/session` with `{}` and the station selector returns an anonymous visitor cookie and advertised cameras. A `GET /api/monitor/cameras/top?robot_id=<id>` using that cookie returns a JPEG or `503` when the station has no frame. The game uses a separate visitor for viewing and retains the last good image in the browser during interruptions. Confirmed December 11 against both hosted YAM stations.
- [Cloudflare D1 binding API](https://developers.cloudflare.com/d1/worker-api/d1-database/) documents prepared statements, binding parameters, and returned mutation metadata. The game uses a revision-checked atomic update for its single-room state.
- [Gemini video requests](https://ai.google.dev/gemini-api/docs/video-understanding) and the existing BluPe replay scoring run establish the video input format. The selected scoring model is Gemini 3.8 Flash. Use the same provider API and keep it server-side.
