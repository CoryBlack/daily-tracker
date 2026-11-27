# Daily: Alexa skill

Say **"Alexa, tell brain dump to add buy groceries"** and the task lands in the Daily app's
To do list. Add a day and it goes to Time-sensitive instead:

- "Alexa, tell brain dump to add call the dentist **on Friday**"
- "... add pay rent **tomorrow**", "... **next week**", "... **on December 3rd**", "... **in two weeks**"
- **"Alexa, open brain dump skill"** → "What should I add?" → "buy groceries" (on the Echo the word "skill" is needed; without it Alexa says she can't help)

Alexa answers "Added Call the dentist, due Friday." The task shows up the next time the app
syncs (whenever you open it).

Keep the "to add": without it, Alexa's built-in reminders and to-do list grab task-like
sentences before the skill sees them. **Alexa+ intercepts list-like requests entirely** (it answered "open daily tasks" with its own
to-do list and turned "brain dump" into a native list), so the skill needs the original
Alexa ("Alexa, exit Alexa Plus"). Avoid names with task/list/reminder/note words.

## How it works

`lambda/index.js` runs as an Alexa-hosted skill (free, no AWS account or credit card). It reads
`data.json` from the private `daily-data` repo, appends one task in the same shape the app
uses, and writes it back with the file's sha. If the app wrote in between, GitHub rejects the
write and the skill re-reads and retries, so nothing is overwritten. Like the app, it refuses
to write if the file is damaged or was written by a newer version of the app.

The skill stays in **development** mode: it works on Echo devices signed into your Amazon
account and is never published.

## Setup

1. **GitHub token** (just for the skill, so you can revoke it on its own): GitHub → Settings →
   Developer settings → Fine-grained tokens → Generate new token. Name it "Daily Alexa skill",
   Repository access → *Only select repositories* → `daily-data`, Permissions →
   **Contents: Read and write**.
2. **Create the skill**: sign in at https://developer.amazon.com/alexa/console/ask with the same
   Amazon account as your Echo → **Create Skill**. Name "Daily Tasks", locale English (US),
   type **Other → Custom**, hosting **Alexa-hosted (Node.js)**, template **Start from scratch**.
3. **Voice model**: Build → Interaction Model → **JSON Editor** → replace everything with
   `interaction-model.json` → Save → **Build skill**.
4. **Code**: Code tab → replace `lambda/index.js` and `lambda/package.json` with the files here.
   Create `lambda/config.js` from `lambda/config.example.js` and fill in the token and your
   Skill ID (Build → Endpoint). Save → **Deploy**.
5. **Test**: Test tab → set testing to **Development** → type "tell brain dump to add buy milk".
   Then try it on your Echo.

The real `config.js` only ever lives in the Alexa console; `.gitignore` keeps it out of this repo.

## Updating

After changing `lambda/index.js` here, paste it into the console's Code tab and Deploy again.
`config.js` there is left as is. If the app's `SCHEMA_VERSION` is ever bumped, update
`KNOWN_SCHEMA` in `lambda/index.js` too (the skill refuses to write until you do).

## Tests

`tests/run.sh` (or `node tests/alexa.test.js`) checks the spoken-date parsing and the
GitHub write against a mock that simulates conflicts, newer schemas and missing files.
