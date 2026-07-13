from datetime import datetime

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, Text

from app.database import Base


class Note(Base):
    __tablename__ = "notes"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String(255), nullable=False)
    content = Column(Text, nullable=False)
    author = Column(String(100), nullable=False, default="anonymous")
    # owner_id ties a note to the user who created it.
    # nullable=True so existing rows without an owner don't break on migration.
    # In a real migration you'd backfill then add NOT NULL.
    owner_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    # index=True → creates ix_notes_created_at. The list endpoint sorts by
    # created_at DESC; without this index Postgres full-sorts the whole table on
    # every call, which degrades badly as the table grows (see LOAD_TEST_FINDINGS).
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False, index=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)
