# Ladh web game

A phone-first card game: practise against bots, or create a room for 4 to 6 friends with live voice chat.

## Files
- `index.html` – screens and styles (deep green portrait design)
- `engine.js` – rules engine (A♠ opening, follow suit or cut, clean round vs pick-up, safe/out, the Ladh)
- `room.js` – table controller: the host runs the real game; friends only see their own cards
- `app.js` – drawing, sounds, rooms and voice
- `vendor/peerjs.min.js` – PeerJS 1.5.5 (MIT) for direct player-to-player connections
- `mockup/` – the first table design

## How online play works
- No game server of your own: the host's phone runs the game, friends connect directly to it (WebRTC).
- PeerJS's free public server (0.peerjs.com) is only used to introduce the players to each other.
- Voice also goes directly between players. Each player can mute their own mic and mute anyone else on their own phone.
- If a player doesn't play within 10 seconds, the host plays a legal card for them (a countdown shows by the turn line).
- Emoji reactions above the turn line go to everyone in the room and float up by the sender's name.
- Room links look like `https://<your-site>/#room-K7QF`.

## Hosting
It's a static site, so any free static host works (GitHub Pages, Netlify, Vercel). It must be served over https,
because browsers only allow the microphone and WebRTC on secure pages.

## Known limits
- If the host leaves, the room ends.
- On some strict mobile or office networks players can't connect directly. That needs a TURN relay server
  (for example a paid plan from a TURN provider, or a small self-hosted coturn server). Add it in `app.js`
  where `new Peer(...)` is created, using the `config.iceServers` option.
- The free PeerJS server has no uptime guarantee; for a big launch, run your own `peerjs-server`.
