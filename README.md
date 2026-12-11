# BluPe Challenge Game

A public game for watching physical BluPe YAM runs and staking virtual poker chips. Spectators can watch anonymously. Join Game records a player's name and email and issues 100 game-only chips. The room queues challenges with stakes on both sides. Gemini 3.8 Flash judges the matched replay. Any joined player can propose an override, and one other player can veto it.

## Build and hosting

Use Node 22.13 or newer. Run `npm run build` for the Worker artifact and `npm test` for the game rules and allocation tests. The Worker serves the web app and keeps the single pilot room in its D1 `DB` binding. Apply the migration in `drizzle/` through the host's database deployment workflow.

Set these on the host. Keep values for credentials outside Git.

| Setting | Purpose |
| --- | --- |
| `BLUPE_RUNNER_ORIGIN` | Exact HTTPS origin of the approved existing BluPe runner. |
| `BLUPE_ROBOT_ID` | Approved physical YAM station identifier. |
| `BLUPE_PROVIDER`, `BLUPE_POLICY_MODEL` | Selected, configured BluPe physical execution approach and model. |
| `BLUPE_EXECUTOR` | Set to `controller` when the selected BluPe runner uses direct robot-controller execution. |
| `BLUPE_PROVIDER_KEY` | Provider credential if required by that runner. |
| `GEMINI_API_KEY` | Server-side Gemini API credential for reviewing the evidence and suggesting challenges. |
| `GEMINI_JUDGE_MODEL` | Optional exact model configuration. The selected default is `gemini-3.8-flash`. |

Read the [BluPe Harness contract](docs/BLUPE-HARNESS-CONTRACT.md), [control contract](docs/CONTROL-CONTRACT.md), and [working checklist](docs/COMPLETION-CHECKLIST.md) before physical verification. The adapter uses the existing runner's visitor session, Run, status and Stop operations. [BluPe Robot API](https://blupe.io/docs/robot-api/)

The room can accept proposals and bets before the physical backend is configured. The connection status explains when hardware launch is unavailable. Use a provisioned or funded runner identity for the public game. Guest allowance sessions belong to individual Playground visitors. A matched public replay is required for judging.

Name and email remain on the server. The confirmed runner’s name appears with the run and the BluPe runner receives both fields for attribution. Game cookies and runner capabilities remain separate.
