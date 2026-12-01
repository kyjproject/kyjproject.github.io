"""Label every question with its ID in each College Board bank.

  student_bank_id    ID in the Student Question Bank (this database's `id`)
  educator_bank_id   ID of the same question in the Educator Question Bank
  cb_internal_id     College Board's own identifier, shared by both banks

Reads db/bank_ids.json, so it can be re-run after any import or edit.
"""
import glob
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MAP_PATH = os.path.join(ROOT, "db", "bank_ids.json")
PATTERNS = [os.path.join(ROOT, "db", "categories", "*.json"),
            os.path.join(ROOT, "db", "batches", "*", "questions", "*.json")]
FIELDS = ("student_bank_id", "educator_bank_id", "cb_internal_id")


def main():
    with open(MAP_PATH) as f:
        mapping = json.load(f)
    total = full = 0
    for pattern in PATTERNS:
        for path in sorted(glob.glob(pattern)):
            with open(path) as f:
                records = json.load(f)
            for r in records:
                ids = mapping.get(r["id"])
                if ids:
                    r.update({k: ids.get(k) for k in FIELDS})
                total += 1
                full += bool(r.get("cb_internal_id"))
            with open(path, "w") as f:
                json.dump(records, f, indent=2, ensure_ascii=False)
    print(f"{full} of {total} questions carry all bank IDs")


if __name__ == "__main__":
    main()
