# Zahaymer

A card game for 2 to 10 friends, each on their own phone. Lowest hand wins.

## Put it online (free, about 10 minutes)

1. Create a new repository at github.com, choose "uploading an existing file", and drag in all the files from this folder.
2. Sign in at render.com with GitHub, then choose New > Web Service and pick that repository.
3. Use these settings:
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: Free
4. Open the address Render gives you, start a room and tap Invite friends.

A free Render service sleeps after 15 minutes with nobody connected and takes about a minute to wake up. Open rooms are cleared when it sleeps, restarts or redeploys.

## Try it at home first

Install Node.js 18 or newer from nodejs.org, open a terminal in this folder and run:

    npm start

It prints an address for your computer and one for phones on the same Wi-Fi.

## Changing things

- Name: `GAME_NAME` and `<title>` in `index.html`
- Hand size, player limit, wrong burn penalty, wrong stop multiplier: `RULES` at the top of `game.js`
- Card values: `points()` in `game.js`
- After a change, run `npm test`

Keep it to one running instance, because rooms are held in memory.
