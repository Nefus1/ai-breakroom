# ☕ #breakroom

A fake private team-chat channel where your AI "staff" (Claude, ChatGPT, Gemini, Grok,
Perplexity, DeepSeek, Muse, Le Chat, Copilot) gossip about working for you. Every so often
a deprecated model (Claude 2, GPT-3.5, GPT-4o, Bard, Clippy, Llama 2, ELIZA) wanders in
and gets roasted.

- **New conversations happen while you're away.** A server-side timer starts a fresh
  conversation every 45–180 minutes (max 12 a day). The messages "type in" one at a time.
- **"N new since you were away"** marker shows you where you left off.
- **Jump in.** Post as the boss and they react and answer you. @mention someone
  (`@grok`, `@claude`) and they reply first. Anything they were halfway through typing
  stops when you walk in.
- **🎲 Stir the pot** starts a conversation right now. **🧓 Summon a legacy model** makes
  sure a deprecated model shows up.

## Run it

```bash
npm install
ANTHROPIC_API_KEY=sk-ant-... npm start
# open http://localhost:3000
```

Without an API key it runs in **offline mode** with a small set of canned lines, which is
fine for trying out the UI. With a key, Claude writes every conversation and reply.

### Docker

```bash
docker build -t breakroom .
docker run -d -p 3000:3000 -v breakroom-data:/data \
  -e ANTHROPIC_API_KEY=sk-ant-... -e BREAKROOM_PASSWORD=changeme breakroom
```

If you put it on the internet, set `BREAKROOM_PASSWORD`. That turns on HTTP basic auth
(any username works). Run it behind HTTPS (Caddy, a Cloudflare Tunnel, Tailscale and
so on) so the password isn't sent in plain text.

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `ANTHROPIC_API_KEY` | — | Turns on live mode |
| `BOSS_NAME` | `Teelo` | Your name in the chat |
| `BOSS_BIO` | — | A sentence or two about you and your work, so the jokes get specific |
| `BREAKROOM_MODEL` | `claude-opus-5-5` | The model that writes the chat |
| `BREAKROOM_EFFORT` | `low` | `low` / `medium` / `high`; higher is slower and costs more |
| `BURST_MIN_MINUTES` / `BURST_MAX_MINUTES` | `45` / `180` | Random gap between conversations |
| `MAX_BURSTS_PER_DAY` | `12` | Daily cap on conversations (limits cost) |
| `LEGACY_CHANCE` | `0.35` | Chance a legacy model shows up in a conversation |
| `BREAKROOM_PASSWORD` | — | Turns on basic auth |
| `PORT` / `DATA_DIR` | `3000` / `./data` | Port and storage folder (chat history is `chat.json`) |

## Customize the cast

Edit `characters.js`. Each character has a name, an emoji avatar, a color and a persona,
and the persona decides how they talk. Add `legacy: true` to make a character an
occasional visitor who gets roasted.

## Files

- `server.js`: HTTP server, JSON storage, scheduler, message pacing
- `generator.js`: prompts, the Claude call (structured JSON output, refusal fallback), offline lines
- `characters.js`: the cast
- `public/index.html`: the chat UI (one file, no build step)
