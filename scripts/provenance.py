"""Where each question came from and when it was acquired.

Every record in db/categories/*.json carries, next to its College Board `id`:
  source         one of SOURCES (add new ones here as new places are used)
  date_acquired  YYYY-MM-DD the question was obtained
Once stamped, a question keeps its values even if its PDF is parsed again.
"""
import datetime
import glob
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CATEGORIES_DIR = os.path.join(ROOT, "db", "categories")
SOURCES = {
    "student_question_bank": "College Board Student Question Bank",
    "educator_question_bank": "College Board Educator Question Bank",
    "manual": "Written or proposed by hand",
    "other_website": "Another website",
}
FIELDS = ("source", "date_acquired")


def pop_source_arg(argv):
    """Remove an optional --source=NAME from argv and return NAME."""
    source = "student_question_bank"
    for arg in list(argv):
        if arg.startswith("--source="):
            source = arg.split("=", 1)[1]
            argv.remove(arg)
    if source not in SOURCES:
        sys.exit(f"unknown --source {source!r}; choose from {', '.join(SOURCES)}")
    return source


def file_date(path):
    return datetime.date.fromtimestamp(os.path.getmtime(path)).isoformat()


def stamp(records, source, date_acquired=None):
    """Fill in missing fields, preferring what the database already says."""
    known = {}
    for path in glob.glob(os.path.join(CATEGORIES_DIR, "*.json")):
        with open(path) as f:
            known.update({r["id"]: r for r in json.load(f)})
    today = datetime.date.today().isoformat()
    for record in records:
        old = known.get(record.get("id"), {})
        for field, new in zip(FIELDS, (source, date_acquired or today)):
            record[field] = old.get(field) or record.get(field) or new
    return records


def missing(records):
    return [r.get("id") for r in records if not all(r.get(f) for f in FIELDS)]
