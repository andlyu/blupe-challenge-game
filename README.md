# BluPe Challenge Game

A public game for watching physical BluPe YAM runs and staking virtual poker chips. Spectators can watch anonymously. Join Game records a player's name and email and issues 100 game-only chips. A proposal pairs a robot prompt with Dream-1 Beta, GPT-6 Astra, or Gemini 4 Argon. The proposer can change the default YAM station and whole-minute time limit under run settings. Betting opens when the proposal is posted, and the room queues challenges with stakes on both sides. Gemini 3.8 Flash judges whether the matched replay shows the robot completing the prompt. Any joined player can propose an override, and one other player can veto it.

The room shows the room-facing Observer camera beside the featured challenge. Each occupied seat shows its available chips. Spectators see numbered real seats, and joined players see display names. Pixel, Scout, and Comet are labeled demo characters with 100 sample chips each. They appear while the room waits for two real players. Use Full screen for a room display, or open the game on a phone to bet. The featured round follows the active run, then the top of the queue when the room is idle.

## Character portraits

The nine illustrated heads in `game/seat-characters.webp` are assigned in join order. Wave and Cheer briefly appear on the sender's character for everyone seated.

<details>
<summary>Built-in ImageGen prompt</summary>

> Use case: illustration-story. Asset type: one transparent square sprite sheet of nine original adult character head portraits for tiny seats in an online robot watch party. Arrange exactly nine heads in an evenly spaced 3 by 3 grid. Every head is centered in its own equal square cell, fits well inside it with ample transparent gutters, and is wholly separate from its neighbors. Cropped head and neck only, front or gentle three-quarter view, no circles, cards, bodies, objects, borders, labels, or text. Art direction: friendly small game sprites, hand-drawn gouache with clean dark edges, big simple expressive facial features readable at 40 pixels, contemporary hair and one or two pairs of glasses. Nine clearly different adult faces across a range of skin tones, hairstyles and presentations. Quiet warm umber, coral, soft violet and teal accent colors appropriate against dark forest green, balanced contrast. Transparent backdrop throughout.

</details>

Gemini's starter prompts use the station's block and tray. BluPe receives the same prompt shown on the proposal. A verdict of Unclear settles as No unless an override goes through. Players have 30 seconds to propose an override and a further 30 seconds to veto one that is proposed.

## Build and hosting

Use Node 22.13 or newer. Run `npm run build` for the Worker artifact and `npm test` for the game rules and allocation tests. The Worker serves the web app and keeps the single pilot room in its D1 `DB` binding. Apply the migration in `drizzle/` through the host's database deployment workflow.

Set these on the host. Keep values for credentials outside Git.

| Setting | Purpose |
| --- | --- |
| `BLUPE_RUNNER_ORIGIN` | Exact HTTPS origin of the approved existing BluPe runner. |
| `GEMINI_API_KEY` | Server-side Gemini API credential for reviewing the evidence and suggesting challenges. |
| `GEMINI_JUDGE_MODEL` | Optional exact model configuration. The selected default is `gemini-3.8-flash`. |

Read the [BluPe Harness contract](docs/BLUPE-HARNESS-CONTRACT.md), [control contract](docs/CONTROL-CONTRACT.md), and [working checklist](docs/COMPLETION-CHECKLIST.md) before physical verification. The adapter uses the existing runner's visitor session, Run, status and Stop operations. [BluPe Robot API](https://blupe.io/docs/robot-api/)

The room can accept proposals and bets while the physical backend reconnects. The game reads the Playground's YAM roster and the selected stations' advertised direct-controller options. Ordinary OpenAI and Anthropic runner choices follow the Playground picker. When a runner requires a provider key, the current player supplies it for that launch. The game forwards it to BluPe and keeps it out of its database. Reusing each player's BluPe visitor cookies preserves upstream guest and usage limits. A matched public replay is required for judging.

Name and email remain on the server. The confirmed runner’s name appears with the run and the BluPe runner receives both fields for attribution. Game cookies and runner capabilities remain separate.
