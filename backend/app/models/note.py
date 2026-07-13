from datetime import datetime

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.dialects.postgresql import ARRAY, TSVECTOR

from app.database import Base


class Note(Base):
    __tablename__ = "notes"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String(255), nullable=False)
    content = Column(Text, nullable=False)
    author = Column(String(100), nullable=False, default="anonymous")
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    # "private": only owner + admin can read/write
    # "public" : all authenticated users can read; only owner + admin can write
    visibility = Column(String(10), nullable=False, default="private")
    # index=True → ix_notes_created_at. The list endpoint sorts by created_at DESC;
    # without this index Postgres full-sorts the whole table on every call, which
    # degrades badly as the table grows (see LOAD_TEST_FINDINGS §2/§7). Created via
    # the Alembic migration that accompanies this change.
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False, index=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)
    # NULL = live note.  Non-NULL = soft-deleted at this timestamp.
    # All normal queries must filter WHERE deleted_at IS NULL.
    # Hard delete (and cascade to shares/links/attachments) happens via a scheduled job (F-12).
    deleted_at = Column(DateTime, nullable=True, default=None)
    # Free-form tags stored as a PostgreSQL TEXT[] array.  GIN index (see migration)
    # enables fast `@>` (contains) queries.  Normalised to lowercase at write time.
    tags = Column(ARRAY(String), nullable=False, server_default="{}")
    # Maintained by a DB trigger (notes_search_vector_trigger) on INSERT/UPDATE.
    # title weighted A (higher), content weighted B — ts_rank respects this ordering.
    search_vector = Column(TSVECTOR, nullable=True)
