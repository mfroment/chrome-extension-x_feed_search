# X Feed Search Extension

## Overview

X Feed Search is a Chrome extension for X (formerly Twitter) that adds a "Search in feed" bar right below X's own search bar in the sidebar. X's search looks across the whole site; this one scrolls through the page you're on until it finds a match. For example, you can find the last post you read on your timeline, then read back up to the latest one.

Each post (or person, on follower lists) also gets a number under its avatar, so you can keep track of how far you've scrolled.

## Installation

1. Clone or download this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the repository folder.
4. Open or refresh a tab on `x.com`.

After you change the code, click the reload button on the extension's card in `chrome://extensions`, then refresh the X tab.

## Usage

- Type a word or name in **Search in feed** and press **Enter**, or click the magnifier icon.
- While it searches, the icon turns into a blue pause button and the page scrolls down automatically.
  - To pause, press **Enter** again or click anywhere on the search bar.
  - To resume, press **Enter** or click the magnifier.
- When a match is found, it's scrolled to the middle of the screen and the matching text is highlighted.
  - Search again to find the next match further down.
- Matching ignores case and accents (`jose` finds "José"), and full-width letters (`jack` finds "Ｊａｃｋ").
- If you open another page during a search, the search pauses. Come back and resume to continue.

## Supported pages

| Page | URL |
|---|---|
| Home timeline | `/home` |
| Bookmarks, including folders | `/i/bookmarks`, `/i/bookmarks/<folder>` |
| History and its tabs | `/i/history`, `/i/history/likes` |
| Notifications | `/notifications`, `/notifications/mentions`, `/notifications/verified` |
| Trending topics | `/i/trending/<id>` |
| Any profile and its tabs | `/<handle>`, `/<handle>/with_replies`, `/media`, `/likes`, `/highlights`, `/articles` |
| Follower and following lists | `/<handle>/followers`, `/following`, `/verified_followers`, `/followers_you_follow` |

On follower and following lists, the search matches a person's name, @handle and bio.

## 📄 License
This project is licensed under the **GNU General Public License Version 3**. License details available [here](https://www.gnu.org/licenses/gpl-3.0.txt).
