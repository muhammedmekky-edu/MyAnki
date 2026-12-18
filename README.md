# MyAnki

MyAnki is an offline flashcard app for studying from Excel and CSV decks. It uses an SM-2–style review schedule and keeps study history on your computer.

![MyAnki dashboard showing a daily review goal and three flashcard decks](docs/myanki-dashboard.jpg)

## Get started

### Windows portable ZIP

Download the Windows x64 ZIP from [Releases](https://github.com/muhammedmekky-edu/MyAnki/releases), extract the whole folder to a writable location, and double-click `start.bat`. Keep the console open while studying. The ZIP includes the Node.js runtime and spreadsheet library, so you can start without installing either one or connecting to the internet. Use your existing browser.

### Run from source

You’ll need Node.js 22 or newer, npm, and a modern browser.

```sh
npm ci --offline --no-audit
npm start
```

Open [MyAnki](http://127.0.0.1:3847/). On Windows, you can also run `start.bat` after installing the dependency. The spreadsheet library ships with this repository, so installation and study sessions work offline after you have a copy of the project and Node.js.

## Import a deck

In **Decks**, choose **Import Excel** and select an `.xlsx`, `.xls`, or `.csv` file. You can also put files in the local `decks/` folder and click **Reload Folder**. Use these column headers in the first row.

| Column | What it contains |
| --- | --- |
| `question` | The prompt on the front of the card |
| `answer` | The answer revealed during study |
| `part` | Optional topic or section |
| `card_id` | Optional ID, unique across the deck folder, that keeps review history linked when you rename the file or edit the prompt |

Start with **Study** for scheduled reviews, **Exam** to review the whole deck, or **Focus Weak** to revisit missed or difficult cards. Press **Space** to reveal the answer and **1–4** to rate it from **Again** to **Easy**. **Options → Motion** offers Full, Subtle, and Off. MyAnki also honors the browser’s reduced-motion preference.

## Local data and backups

- Reviews and session history sync to `data/study_memory.xlsx`. The app saves reviews locally while Excel has the workbook open and retries the sync automatically.
- Download the workbook from **Options**. Back up the `data/` and `decks/` folders to keep your history and original questions together.
- Notes, bookmarks, favorites, and in-progress sessions live in the browser profile. They are separate from the Excel workbook.
- **Drop** moves a deck into **Removed decks**. You can restore it from the **Decks** screen with its review history.

The server listens on `127.0.0.1` and is intended for use on your own computer.

## Development

```sh
npm test
```

The tests cover scheduling, spreadsheet import, workbook recovery, review persistence, and deck removal and restoration. The project is licensed under the [MIT License](LICENSE).
