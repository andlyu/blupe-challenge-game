# BluPe and hosting references

Checked December 11, 2026.

- [BluPe Session and runner API](https://blupe.io/docs/robot-api/) documents the visitor cookie and CSRF token for the runner's session, Run, status and Stop operations. The configured server owns the policy and waypoint validation. Compare against the upstream `RunnerPolicyClient` implementation and the host's matching runner checkout before deployment.
- [Cloudflare D1 binding API](https://developers.cloudflare.com/d1/worker-api/d1-database/) documents prepared statements, binding parameters, and returned mutation metadata. The game uses a revision-checked atomic update for its single-room state.
- [Gemini video requests](https://ai.google.dev/gemini-api/docs/video-understanding) and the existing BluPe replay scoring run establish the video input format. The selected scoring model is Gemini 3.8 Flash. Use the same provider API and keep it server-side.
