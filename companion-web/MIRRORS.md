# Q-Proof web app: the loader and mirrors

The web app opens from a small loader served by GitHub Pages, from this repository. The loader page and
`loader.js` hold the release's SHA-256 fingerprint for every app file, the same ones written in the
timestamped release note. The app files themselves come from mirrors.

How a visit goes:

1. GitHub Pages serves the loader (a few kilobytes).
2. The loader picks a mirror at random, fetches every app file from it and checks each against the
   fingerprints. A mirror with any file that differs is skipped and the next is tried. GitHub Pages' own
   copy of the app is the last resort.
3. Only when every file matches does the app start, one file at a time, each with the browser's own
   integrity check (SRI). A mirror that serves something different on the second request is stopped by
   the browser, and nothing after that file runs.
4. If no copy matches, the app doesn't start, and the page offers a ready report of the mismatch to post
   as a GitHub issue.

So a mirror can serve the app or fail to, and nothing else: it can't change the code that runs. What
remains to trust is GitHub Pages serving the loader, and anyone can compare the loader's fingerprint
with the release note.

## Running a mirror

- Serve the release's `companion-web/dist` folder as it is, over https.
- Send `Access-Control-Allow-Origin: *` with every file (the loader fetches across sites).
- No redirects; nothing to run on the server.
- To be listed, open a pull request adding your https address to `companion-web/loader/mirrors.json`.
  The list is part of each release's loader.

## Checking a mirror

`checker/check-hosts.mjs` fetches each listed mirror's files and compares them with the release
fingerprints. Anyone can run it and get the same answer.
