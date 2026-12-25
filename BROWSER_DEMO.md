# Neural browser demo

A browser-accessible portfolio demo of the Neural desktop app. It reuses the
desktop React UI, with two substitutions made only in demo builds:

| Desktop app (Tauri) | Browser demo |
|---|---|
| Commands run in a real shell on your machine | Commands run in an **in-browser simulator** against a read-only sample project. No real shell or process is ever started. |
| AI calls made by the Rust backend with your key | AI calls go to a small server function (`/api/ai`) that holds the key |
| Accounts, history, preferences (SQLite) | Disabled |

The desktop app is unchanged: `npm run tauri dev` / `npm run tauri build`
never include the demo code (`import.meta.env.MODE` is only `demo` in demo builds).

## What visitors can do

- Run simulated commands: `pwd`, `ls`, `cd`, `cat`, `find`, `grep`, `echo`,
  `clear`, `git status`, `git log`, `python --version`, `node --version`, `help`
  (chain with `&&`, `||`, `;`; pipes and redirection are not supported).
- `/<request>` for AI command generation; typos trigger AI auto-correction;
  failed commands get AI error analysis; **?** explains a command or its output.
- A banner and a "simulated" tag on every block make clear that execution is simulated.

AI-generated commands are checked against the simulator's supported set before
they run. Unsupported ones are shown with a warning and are never executed.

## Run locally

1. Put a Groq key in the project's `.env` (gitignored; the desktop app reads the same variable):

       GROQ_API_KEY=your-free-tier-key

2. Start the demo dev server, then open http://localhost:1430:

       npm run dev:demo

   Or test the production build: `npm run build:demo` then `npm run preview:demo`
   (http://localhost:1431).

3. Run the tests: `npm run test:demo`.

The demo server reads only `GROQ_*` variables, on the Node side; they are never sent to the browser.

## Deploy to Vercel

1. Push the branch containing the demo to GitHub.
2. In Vercel: **Add New → Project → Import** this repository. Settings come from
   `vercel.json` (install `npm ci --legacy-peer-deps`, build `npm run build:demo`,
   output `dist-demo`, function `api/ai.js`).

   Why `--legacy-peer-deps`: the existing dependency `ansi-to-react@6.1.6`
   declares a peer range of React 16/17 while the app uses React 19, so a strict
   `npm ci` stops with ERESOLVE. The flag installs exactly the versions in
   `package-lock.json` (the lockfile is not changed); it only skips that peer
   check. If you install locally from scratch, use the same command.
3. **Settings → Environment Variables**:
   - `GROQ_API_KEY` (required): a free-tier key with **no billing enabled**.
   - `GROQ_MODEL` (optional): defaults to `openai/gpt-oss-120b`.
   - `DEMO_ALLOWED_ORIGIN` (optional): extra allowed origins, comma-separated,
     e.g. a custom domain. Vercel's own deployment URLs are allowed automatically.
4. Deploy. Production deployments are public at `https://<project>.vercel.app`.
   Preview deployments (non-production branches) are protected by Vercel
   Authentication by default, so use the production deployment for your portfolio link.

## Security notes and limitations

- **No real execution.** The simulator interprets a fixed command set over static
  data. Its code imports nothing that can start processes or touch a filesystem
  (enforced by `src/demo/isolation.test.js`).
- **Key stays server-side.** `GROQ_API_KEY` is only read by `api/ai.js` (and the
  local dev server). It is never in frontend code or responses (tested).
- **Requests are constrained:** POST only, 8 KB body limit, 2,000-character
  prompts (the browser clips "Explain Output" text to fit), 300-character
  commands, 2,000-character error output, three fixed actions, fixed
  model, 15 s provider timeout, secrets redacted before they reach the AI.
- **Origin check (Vercel):** requests must come from the deployment's own
  domain: Vercel's deployment URLs, any alias the page was opened on (the
  Origin must equal `https://` + the request host), or `DEMO_ALLOWED_ORIGIN`.
  This stops other websites from using the endpoint; non-browser clients can
  forge headers, which is why the rate limits and free-tier key matter.
- **Privacy:** the banner tells visitors that AI requests are processed by Groq
  and not to enter personal or sensitive information.
- **Rate limits are best-effort.** The server allows about 20 AI requests per IP
  and 300 overall per 10 minutes, and each browser session is capped at 40. The
  server counters live in each serverless instance's memory: separate instances
  keep separate counts, counters reset on cold starts, and the browser cap can be
  cleared by the visitor. They slow casual abuse but are **not** a hard quota.
  The real backstop is the provider: keep the Groq key on the free tier without
  billing, so the worst case is an exhausted quota (the demo's AI pauses), never
  a bill. For a hard shared limit later, use a shared store such as Upstash Redis.
- The prompts in `api/_lib/prompts.js` are copied from `src-tauri/src/ai.rs`
  (OS fixed to Linux/Bash, plus a demo rule). Update them if the desktop prompts change.
