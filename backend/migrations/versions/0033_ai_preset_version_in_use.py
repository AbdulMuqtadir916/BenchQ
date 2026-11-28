"""The version of an AI preset that's in use (Zuhair 2026-11-27; 08-ai-presets.md).

Revision ID: 0033
Revises: 0032
Create Date: 2026-11-27 20:00:00.000000

`ai_presets.current_version`: the number of the version the preset runs. Choosing an older version moves it there and
saves no new version; an edit saves the next number and moves it to that. Every preset starts on its newest version,
so nothing changes until someone chooses. Follows 0032.
"""
import sqlalchemy as sa
from alembic import op


revision = '0033'
down_revision = '0032'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('ai_presets', sa.Column('current_version', sa.Integer(), nullable=False, server_default=sa.text('1')))
    op.execute("UPDATE ai_presets p SET current_version = v.newest FROM "
               "(SELECT preset_id, max(version) AS newest FROM ai_preset_versions GROUP BY preset_id) v "
               "WHERE v.preset_id = p.id")
    op.create_check_constraint('ck_ai_presets_current_version', 'ai_presets', 'current_version >= 1')


def downgrade():
    op.drop_constraint('ck_ai_presets_current_version', 'ai_presets', type_='check')
    op.drop_column('ai_presets', 'current_version')
