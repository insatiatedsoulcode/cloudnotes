"""Add index on notes.created_at

The list endpoint sorts by created_at DESC. Without an index Postgres full-sorts
the entire notes table on every call, which degrades badly under sustained load
(load testing measured p95 climbing to ~10s as the table grew; see
LOAD_TEST_FINDINGS §2/§7). This turns the plan into a bounded Index Scan Backward
that no longer scales with table size (~33ms → ~0.6ms at 100k rows).

Revision ID: b7d3e9f1a2c4
Revises: a8b9c0d1e2f3
Create Date: 2026-07-13 00:00:00.000000
"""

from alembic import op

revision = 'b7d3e9f1a2c4'
down_revision = 'a8b9c0d1e2f3'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_index('ix_notes_created_at', 'notes', ['created_at'])


def downgrade() -> None:
    op.drop_index('ix_notes_created_at', table_name='notes')
