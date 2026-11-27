// Copy this to config.js IN THE ALEXA CONSOLE (Code tab → lambda folder) and fill it in.
// Never commit config.js: it holds a GitHub token. (.gitignore excludes it.)
module.exports = {
  GITHUB_USER: 'CoryBlack',
  GITHUB_REPO: 'daily-data',
  GITHUB_BRANCH: 'main',
  // Fine-grained token: only the daily-data repo, Contents → Read and write.
  GITHUB_TOKEN: 'github_pat_PASTE_HERE',
  // Your skill's ID (Alexa console → Build → Endpoint, "Your Skill ID"). Requests from any
  // other skill are refused.
  SKILL_ID: 'amzn1.ask.skill.PASTE_HERE',
  // Used only if the Echo's own time zone can't be read; decides what "today" means.
  TIMEZONE: 'America/Los_Angeles'
};
