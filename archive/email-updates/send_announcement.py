#!/usr/bin/env python3
"""Email an announcement to subscribers who opted in on the site.

  python3 scripts/send_announcement.py --id v3.0 --topic releases \\
      --subject "KYJ-SAT 3.0" --file notes.txt              # preview only
  ... --test-to you@example.com                             # one test email
  ... --send                                                # send for real

--id names the announcement: running it again with the same id only mails
people who have not received it yet (Gmail limits how many go out per day).
Reads cloud_save_url and admin_secret from db/staging/dashboard_config.json.
"""
import argparse
import json
import os
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG_PATH = os.path.join(ROOT, "db", "staging", "dashboard_config.json")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--id", required=True)
    ap.add_argument("--topic", required=True, choices=["releases", "questions", "announcements"])
    ap.add_argument("--subject", required=True)
    ap.add_argument("--file", required=True, help="plain-text message body")
    group = ap.add_mutually_exclusive_group()
    group.add_argument("--test-to")
    group.add_argument("--send", action="store_true")
    args = ap.parse_args()

    with open(CONFIG_PATH) as f:
        config = json.load(f)
    with open(args.file) as f:
        message = f.read().strip()
    payload = {
        "action": "admin_send_announcement",
        "adminSecret": config["admin_secret"],
        "id": args.id,
        "topic": args.topic,
        "subject": args.subject,
        "message": message,
    }
    if args.test_to:
        payload["testTo"] = args.test_to
    elif not args.send:
        payload["dryRun"] = True

    req = urllib.request.Request(
        config["cloud_save_url"],
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "text/plain"},
    )
    with urllib.request.urlopen(req, timeout=330) as res:
        result = json.load(res)
    if not result.get("ok"):
        raise SystemExit("Failed: " + str(result.get("error")))
    if result.get("dryRun"):
        print(f"Preview: {result['due']} subscriber(s) would get this; {result['quota']} email(s) left today. Add --send to send.")
    elif result.get("test"):
        print("Test email sent.")
    else:
        print(f"Sent {result['sent']}, failed {result['failed']}, still to send {result['remaining']}.")


if __name__ == "__main__":
    main()
