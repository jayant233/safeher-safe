# Putting SafeHer online (so phones can install it and use it offline)

Double-clicking `index.html` is fine for testing. Phones only offer "Install app" and offline mode when the app is served over https.

The production deployment is hosted on Vercel:

<https://safeher-five.vercel.app>

The exact Vercel project is named `safeher`; Vercel assigns its public hostname
as `safeher-five`. A second deployment is also available at
<https://safeher-2602.vercel.app>. Both projects are connected to the `main`
branch of the GitHub repository, so new pushes are deployed automatically. Open the link on a phone and use the
browser menu > "Install app" (or "Add to Home screen").

After you change any file, rename `V` in `sw.js` (for example `safeher-v3`) so phones pick up the update.

## Telegram bot setup

Easiest: the app walks you through it. First-run setup (step 2), Contacts > Add Telegram and Share Location > Telegram all show three plain steps, an **Open @BotFather** button and a **Paste token and connect** button (a token pasted into the hand-entry box connects at once; a whole BotFather message is fine, the token is picked out of it). Or set the Vercel variable `TELEGRAM_BOT_TOKEN` (optional) and nobody has to paste anything. In @BotFather: `/newbot`, or `/mybots` > pick the bot > API Token.
