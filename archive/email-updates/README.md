# Email updates (shelved, not shipped)

Opt-in email notifications with double opt-in, subscribers kept in a private
Google Sheet (never this public repo).

- `Code.gs.patch` — apply with `git apply` from the repo root
- `frontend.txt` — CSS, buttons and dialog code for `site/index.template.html`
- `send_announcement.py` — belongs in `scripts/`

To finish: restore those, run `setupSubscribers` in Apps Script, redeploy as a
new version. No real email has been sent with this code.
