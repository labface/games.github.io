# games.github.io

A Jekyll site on GitHub Pages that hosts a collection of single page browser games.
Live at **https://labface.github.io/games.github.io/** once Pages is turned on.

## How it is laid out

```
_games/<slug>.md        Listing for each game: title, description, thumbnail, order
games/<slug>/           The game itself (index.html + its assets), copied as-is
_layouts/game.html      Play page at /play/<slug>/ that frames the game full-window
index.html              Home page grid of every game in _games/
```

Jekyll leaves any file without front matter untouched, so a game folder can hold
any static build output (plain HTML/JS, Vite, Phaser, Godot web export, etc.).

## Adding a game

1. Put the built game in `games/<slug>/` with an `index.html` at its root.
2. Create `_games/<slug>.md`:

   ```yaml
   ---
   title: My Game
   description: One line for the card.
   thumbnail: /games/my-game/thumb.png   # optional, 16:9 looks best
   order: 2                              # optional, sorts the grid
   # draft: true                         # hide from the home page
   # game_url: /games/other-folder/      # only if the folder name differs from the slug
   ---
   Optional notes (controls, credits) shown under the game.
   ```

3. Commit and push. The game shows up on the home page and at `/play/<slug>/`.

### Tips for bundled SPAs

- Build with **relative asset paths**, because the site lives under `/games.github.io/`.
  For Vite set `base: './'`; for Create React App set `"homepage": "."`.
- Use hash routing (`#/level/2`) rather than history routing if the game has routes.
- Prefix `localStorage` keys with the game name so games don't clash (they share one origin).

## Turning on GitHub Pages

In the repo go to **Settings → Pages**, choose **Deploy from a branch**, branch `main`, folder `/ (root)`.

The site is served under `/games.github.io/` because this is a project repo. If you rename the repo
to `labface.github.io` or add a custom domain, set `baseurl: ""` in `_config.yml`.

## Running locally

```sh
bundle install
bundle exec jekyll serve
# open http://localhost:4000/games.github.io/
```
