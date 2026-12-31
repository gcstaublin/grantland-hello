# Grantland

Grant Staublin's About Me page, told as an interrogation. Visitors type into a chat panel to choose which story to read, or type `SCROLL` to read them all on one page.

**Live site:** [grantland-hello.grantstaublin.com](https://grantland-hello.grantstaublin.com)

The chat is scripted, with no AI or server behind it. The site is a single static page built with [Astro](https://astro.build), with plain CSS and JavaScript.

## Run it locally

You need Node 22.12 or later.

```sh
npm install
npm run dev
```

The site opens at `localhost:4321`.

| Command | What it does |
| :-- | :-- |
| `npm run dev` | Starts the dev server |
| `npm run build` | Builds the site into `dist/` |
| `npm run preview` | Serves the built site locally |

## Where things live

```text
public/                  Images and icons
src/
  content/sections/      The articles, one MDX file each
  content.config.ts      The fields an article can have
  data/content.json      Site name, chat wording and offline screen
  components/            Header, chat panel, article template and its parts
  pages/index.astro      The page
  scripts/chat.js        How the chat works
  styles/global.css      Colors, type and layout
```

## Add an article

Add an `.mdx` file to `src/content/sections/`. The chat menu picks it up automatically.

```mdx
---
order: 60
menuLabel: MY NEW STORY
keywords: [lighthouse, road trip]
label: // A NEW STORY //
title: The title of the story
lead: One sentence to draw people in
hero:
  src: /grant-desk.webp
  alt: What the image shows
  caption: An optional caption
tags: [CAREER]
---

Paragraphs are plain Markdown.

> A line starting with > becomes a pull quote.

<Figure src="/marathon.webp" alt="What the image shows" caption="An optional caption" />
```

- **`order`** sets the position in the menu, lowest first, and each article needs its own. Counting in tens leaves room to add one in between. The menu numbers themselves are worked out for you, starting at 0.
- **`menuLabel`** is the text in the chat menu. Visitors can type it, its number or any of the `keywords` to open the article.
- **`keywords`** also match inside longer words: `tech` catches "technology", but `art` would catch "party". Avoid short, common ones.
- **`label`** shows in the site header while the article is open.
- **Images** go in `public/`. Every image needs `alt` text. If one is only decorative, leave it empty: `alt: ""` for the `hero`, or `alt=""` in a `<Figure>`.
- **Optional fields** are `lead`, `hero`, `tags`, `misc` (a fold-out list) and `playlist` (a Spotify embed). For examples of the last two, see `first-design-job.mdx` and `landing.mdx`.
- **`{` and `<`** are code in MDX. To show one in your text, put a backslash before it.

If a required field is missing or two articles share an `order`, the build stops and says which file to fix.

Avoid renaming an article's file once it's live. The filename is its ID, and visitors' browsers use it to remember where they were.

## Change the chat

The wording is in `src/data/content.json`, under `chat`. In the messages, `{menu}` is replaced with the current menu.

To give a command another name, add the word to `chat.commands`. A completely new command also needs a handler in `src/scripts/chat.js`.

## Small screens

Below 900px wide, the chat becomes a drawer that slides up over the article and closes to a bar at the bottom. The articles in the chat menu can be tapped as well as typed.

That width is set in the media queries in `global.css` and the components, and in `smallScreen` in `chat.js`. Change them together.

## Deploy

Merging to `main` publishes the site to GitHub Pages, using the workflow in `.github/workflows/`. Make changes on a branch and open a pull request.
