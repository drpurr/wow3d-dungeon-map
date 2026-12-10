Privacy (non-negotiable):
- Never expose real usernames, first/last names, or emails in anything committed to GitHub (code, docs, comments, READMEs, configs, commit messages, PR descriptions). Use placeholders (<username>, your-username, USER).
- Always use relative paths. Never write absolute paths containing a home directory or username.
  /run/username/Games/... → Games/...
- Never commit secrets, API keys, tokens, passwords, or credentials. Use env vars or obvious placeholders.
- Config/example files must use placeholders only — no real paths or credentials.
- Strip real paths/usernames from any sample logs, error messages, or output.
- Images/screenshots must not show real usernames or personal paths.
- Rules apply to partial matches too.
- Scan all changes before finishing.