"""Read the last 30 days of applied-form counts for one firm. No answers or labels leave PostgreSQL."""
import argparse
import json
from uuid import UUID

from sqlalchemy import text

from backend.models.db import SessionLocal


SUMMARY = text("""
    SELECT field->>'key' AS key, field->>'reason' AS reason, field->>'origin' AS origin,
           field->>'source' AS source, field->>'changed' AS changed, field->>'required' AS required,
           field->>'prefilled' AS prefilled, field->>'human_only' AS human_only, field->>'self_id' AS self_id, count(*) AS fields
    FROM applications CROSS JOIN LATERAL jsonb_array_elements(form_data->'fields') AS field
    WHERE firm_id = :firm AND applied_at >= now() - interval '30 days'
      AND status <> 'saved'
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 1, 2, 3, 4, 5, 6, 7, 8, 9
""")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--firm", required=True, type=UUID)
    args = parser.parse_args()
    with SessionLocal() as db:
        rows = [dict(group) for group in db.execute(SUMMARY, {"firm": args.firm}).mappings()]
        for group in rows:
            print(json.dumps(group))
        # The required fill rate (2026-12-13): required fields Autofill filled and the BDE kept, of those not already
        # filled by the site and not meant for a person to answer.
        counted = [g for g in rows if g["required"] == "true" and g["prefilled"] is None and g["human_only"] is None]
        kept = sum(g["fields"] for g in counted if g["source"] == "autofill" and g["changed"] != "true")
        total = sum(g["fields"] for g in counted)
        print(f"Required fill rate: {kept} of {total}" + (f" ({100 * kept / total:.0f}%)" if total else ""))
    print("Applied snapshots only. Empty fields and abandoned applications are outside this report.")


if __name__ == "__main__":
    main()
