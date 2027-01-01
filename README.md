# Poop League 2027

A poop tracker for a group of friends, covering the year 2027. Everyone logs each one with its **largeness** (five sizes, Tiny to Colossal) and its **liquidity** (seven types, borrowed from the Bristol stool scale). The league table settles the rest.

It is a plain web page that behaves like an app on a phone. There is nothing to install from an app store and there are no accounts: friends open an invite link and pick their name.

## What is in it

- **Log**: one big button, a size, a liquidity type, an optional note. Logs can be backdated, edited and deleted.
- **League**: standings by count, by largeness and by liquidity, a running-total race chart and six titles (Heavyweight, The Faucet, The Bricklayer, Old Faithful, Rapid Fire, Dawn Patrol).
- **Stats**: per player or for everyone: averages, an estimated total output, a liquidity index, a smooth-zone share and a day-by-day calendar of the year.
- **Me**: your own logs, your name and icon, and the invite link.
- Only logs dated in 2027 count. Anything before January 1 is a warm-up.
- A log made with no connection waits on the phone and is sent when the connection is back. Once it has been opened online, the app also opens with no connection.

## How it is put together

- The app is a handful of static files: `index.html` (everything), `sw.js` (lets it open offline), `manifest.webmanifest` and three icons. Any static host can serve them; this repository is set up for GitHub Pages.
- The logs live in a **Firebase Realtime Database** that whoever starts the league creates in their own Google account. The page talks to it directly over its REST API; there is no server of ours in between and no key or password in this repository.
- A league is one random key under `/leagues` in that database. The invite link carries the database address and that key, like `…/?d=your-project-default-rtdb.firebaseio.com&k=…`.

```
/leagues/<key>/meta                 { v, c }                       written once when the league starts
/leagues/<key>/players/<player>     { name, emoji, c }
/leagues/<key>/logs/<player>/<log>  { t, d, m, s, l, n? }          s = size 1..5, l = liquidity 1..7
```

## Setting it up

One person does this once. It takes about five minutes.

### 1. Create the database

1. Go to [console.firebase.google.com](https://console.firebase.google.com), sign in with a Google account and create a project. Analytics can stay off.
2. In the menu pick **Build → Realtime Database → Create Database**. Keep the suggested location and choose **Start in locked mode**. (The app refuses to start a league in a database left in test mode, because test mode is open to everyone and switches itself off after 30 days.)
3. Open the **Rules** tab, replace everything in it with the contents of [`database.rules.json`](database.rules.json) and press **Publish**. The app shows the same rules with a copy button on its first screen.
4. Open the **Data** tab and copy the address at the top. It starts with `https://` and ends with `firebaseio.com` or `firebasedatabase.app`.

### 2. Put the app online

In this repository on GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**. The workflow in `.github/workflows/pages.yml` then publishes the repository on every push to `main`; it can also be started by hand from the **Actions** tab. About a minute after it runs, the app is at `https://<your-user>.github.io/<this-repository>/`.

GitHub's other option, **Source: Deploy from a branch** (`main`, folder `/ (root)`), serves the same files without a workflow; to use it, delete `.github/workflows/pages.yml` first, or its runs will fail.

### 3. Start the league

1. Open the app, choose **Start a league**, paste the database address and press **Start the league**.
2. Add yourself.
3. Press **Share the invite link** and send it to your friends. They open it, add themselves and start logging.

On an iPhone, open the link in Safari, tap the Share button and choose **Add to Home Screen**. It then opens full screen like an app, already in the league; you pick your name once more there.

## Things worth knowing before you rely on it

- **The invite link is the key to the league.** Anyone who has it can read every log and note in that league and can add, change or delete anyone's logs. It runs on the honor system, so send the link only to the people playing.
- **Whoever owns the database can see, change and delete everything in it** from the Firebase console.
- The rules do not let anyone list the leagues in a database: a league can only be read by someone who already knows its key. Someone who knows the database address but not a key cannot read anything in it, but could add leagues of their own to it.
- There are no accounts. Each phone just remembers which player you are. If it forgets (a new phone, cleared browser data, or the Home Screen copy the first time), open the league and pick your name again instead of adding yourself twice.
- Firebase's free plan has limits on storage, downloads and simultaneous connections. A group of friends logging for a year stays far below them, but they are Google's limits and Google can change them.
- It needs a reasonably current browser. On an iPhone that means iOS 15.4 or newer.
- It is a game, not medical advice.

## Running it on your own machine

Serve this folder with any static web server and open it on `localhost`. When the page itself is served from `localhost` or `127.0.0.1`, it also accepts a database address on `localhost` or `127.0.0.1` over plain `http`, which is handy with a local stand-in for the database. Everywhere else it only accepts `https` addresses ending in `firebaseio.com` or `firebasedatabase.app`.

## Tests

`tests/` is not part of the app; it holds the checks the app was built against. They need Node 18 or newer and Playwright with Chromium.

- `node tests/rules-test.js` puts `database.rules.json` through a table of 68 reads and writes that must be allowed or refused.
- `node tests/test.js` drives the app end to end in a phone-sized browser: starting and joining a league, logging, editing and deleting, live updates between two phones, a lost connection, refusals from the database, and the edges of the year. A full run takes a minute or two. Screenshots land in `tests/out/`.

By default both talk to a small stand-in for the database (`tests/mockdb.js`) that decides every request from the text of the rules file. To have Google's own code decide instead, run the Firebase Realtime Database emulator (the jar the Firebase CLI uses for its database emulator) and pass its address:

```
java -jar firebase-database-emulator-v4.11.2.jar --host 127.0.0.1 --port 9000
EMU=http://127.0.0.1:9000 node tests/rules-test.js
EMU=http://127.0.0.1:9000 node tests/test.js
```

Neither way touches a real database. What they cannot show is a real iPhone, or Google's hosted service itself.
