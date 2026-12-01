#!/usr/bin/env python3
"""Add new Reading and Writing questions as a batch.

    python3 scripts/import_batch.py db/batches/2026-11

Reads from the batch folder:
    batch.json             id, label, enabled, date_acquired, source, source_pdf
    source/questions.json  [{id, page, meta, content}] from the question bank
Writes questions/<category>.json. Chart and table images are expected in
images/batch_<id>/<question id>.png. Questions already in the legacy database
are skipped. Re-running overwrites this batch only (including manual edits).
"""
import glob
import json
import os
import sys

import bank_html
import question_files

ROOT = question_files.ROOT
FILES = {"Quantitative Evidence": "command_of_evidence", "Textual Evidence": "command_of_evidence",
         "Cross-Text": "cross-text", "Main Idea": "main_idea"}


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    folder = os.path.abspath(sys.argv[1])
    with open(os.path.join(folder, "batch.json")) as f:
        batch = json.load(f)
    with open(os.path.join(folder, "source", "questions.json")) as f:
        source = json.load(f)
    legacy = set()
    for path in glob.glob(os.path.join(question_files.CATEGORIES_DIR, "*.json")):
        with open(path) as f:
            legacy.update(r["id"] for r in json.load(f))

    places = {}  # fixed mock exams built by build_fixed_mocks.mjs
    mocks_path = os.path.join(folder, "mocks.json")
    if os.path.exists(mocks_path):
        with open(mocks_path) as f:
            for mock in json.load(f)["mocks"]:
                for slot, ids in mock["modules"].items():
                    for order, qid in enumerate(ids):
                        places[qid] = {"form": mock["form"], "slot": slot, "order": order}

    grouped, problems = {}, []
    for item in sorted(source, key=lambda i: i["id"]):
        qid = item["id"]
        if qid in legacy:
            continue
        record, figures = bank_html.record(item["meta"], item["content"])
        image = f"images/batch_{batch['id']}/{qid}.png"
        if figures and not os.path.exists(os.path.join(ROOT, image)):
            problems.append(f"{qid}: missing image {image}")
        record = {
            "id": qid, "source_pdf": batch["source_pdf"], **record,
            "has_image": bool(figures),
            "image_paths": [{"path": image, "position": "stem"}] if figures else [],
            "page": item.get("page"),
            "source": batch["source"], "date_acquired": batch["date_acquired"],
            "batch": batch["id"], "batch_label": batch["label"],
        }
        if qid in places:
            record["mock"] = places[qid]
        name = FILES.get(record["category"], record["category"].lower())
        grouped.setdefault(name, []).append(record)
    if problems:
        sys.exit("\n".join(problems))

    out = os.path.join(folder, "questions")
    os.makedirs(out, exist_ok=True)
    for name, records in sorted(grouped.items()):
        with open(os.path.join(out, name + ".json"), "w") as f:
            json.dump(records, f, indent=2, ensure_ascii=False)
        print(f"  {name}: {len(records)}")
    print(f"{sum(map(len, grouped.values()))} questions written to {os.path.relpath(out, ROOT)}")


if __name__ == "__main__":
    main()
