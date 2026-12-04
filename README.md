# Commonplace

A small, account-free peer-to-peer forum that runs as a static site on GitHub Pages. Create topics, start discussions, react, and share the forum directly with friends.

## Run it

Open `index.html` in a browser to try the local-only forum. For WebRTC connections, deploy it over HTTPS (GitHub Pages provides HTTPS).

## Publish with GitHub Pages

1. Push this repository to GitHub.
2. In **Settings → Pages**, choose **Deploy from a branch**, select `main` and `/ (root)`, then save.
3. Open the published Pages URL. The static site needs no build step or server.

## Connect peers

Forum data is stored in each browser’s local storage; there is no central database. To sync two browsers, both people open the same Pages URL and keep it open:

1. One person selects **Connect peers → Create an invite code**, then sends the generated code to the other person privately.
2. The other person pastes it into **Peer’s invite or response code** and selects **Respond to invite**.
3. They send their response code back. The first person pastes it and selects **Finish connection**.

Once connected, topics, discussions, and reactions sync between those peers over a WebRTC data channel. To add more people, repeat the invite exchange between participants. Signal codes contain temporary connection information; share them only with the intended peer. WebRTC connectivity can depend on network/firewall configuration, and this prototype does not include a TURN relay.

## Important limitations

- This is a prototype, not a permanently hosted public forum. Peers must exchange codes and be online together; there is no searchable global feed or offline delivery.
- Data is not encrypted at rest and has no moderation, deletion, or abuse-prevention tools. Any connected peer can share forum data with others.
- Clearing browser storage removes that browser’s local copy. Keep backups if the content matters.
- No account is needed. A random local peer identifier is used only to keep a person’s reactions consistent in that browser.
