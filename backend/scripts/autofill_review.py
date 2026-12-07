"""Read the last 30 days of applied-form counts for one firm. No answers or labels leave PostgreSQL."""
import argparse
import json
from uuid import UUID

from sqlalchemy import text

from backend.models.db import SessionLocal


SUMMARY = text("""
    SELECT field->>'key' AS key, field->>'reason' AS reason, field->>'origin' AS origin,
           field->>'source' AS source, field->>'changed' AS changed, count(*) AS fields
    FROM applications CROSS JOIN LATERAL jsonb_array_elements(form_data->'fields') AS field
    WHERE firm_id = :firm AND applied_at >= now() - interval '30 days'
      AND status <> 'saved'
    GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5
""")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--firm", required=True, type=UUID)
    args = parser.parse_args()
    with SessionLocal() as db:
        rows = db.execute(SUMMARY, {"firm": args.firm}).mappings()
        for group in rows:
            print(json.dumps(dict(group)))
    print("Applied snapshots only. Empty fields and abandoned applications are outside this report.")


if __name__ == "__main__":
    main()
