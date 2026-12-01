"""The files that make up the question database.

db/categories/*.json            the legacy database
db/batches/<id>/questions/*.json  later additions, one folder per batch

A batch is switched off by setting "enabled": false in its batch.json; after
`./scripts/kyj-sat rebuild` the site and database are the legacy set again.
Legacy files always come first, so existing quick IDs ("Transitions #23")
never move when a batch is added, switched off or removed.
"""
import glob
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CATEGORIES_DIR = os.path.join(ROOT, "db", "categories")
BATCHES_DIR = os.path.join(ROOT, "db", "batches")


def batches(include_disabled=False):
    found = []
    for path in sorted(glob.glob(os.path.join(BATCHES_DIR, "*", "batch.json"))):
        with open(path) as f:
            info = json.load(f)
        if include_disabled or info.get("enabled", True):
            found.append((os.path.dirname(path), info))
    return found


def paths(include_disabled=False):
    out = sorted(glob.glob(os.path.join(CATEGORIES_DIR, "*.json")))
    for folder, _info in batches(include_disabled):
        out += sorted(glob.glob(os.path.join(folder, "questions", "*.json")))
    return out
