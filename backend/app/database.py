from sqlalchemy import create_engine
from sqlalchemy.orm import declarative_base, sessionmaker

from app.config import settings
from app.logger import get_logger

log = get_logger("db")

# echo=False under load: logging every SQL statement is a major throughput drag.
# Flip to True locally when you need to see the exact queries + parameters.
#
# Connection pool is PER WORKER PROCESS. With 4 uvicorn workers, total DB
# connections = 4 × (pool_size + max_overflow) = 4 × 20 = 80, which stays under
# Postgres' default max_connections=100.
engine = create_engine(
    settings.DATABASE_URL,
    echo=False,
    pool_size=12,
    max_overflow=8,
    pool_timeout=10,
    pool_pre_ping=True,   # drop dead connections instead of erroring on them
)

# Mask password in logs (url may be postgresql://user:pass@host/db)
_safe_url = str(engine.url).replace(str(engine.url.password or ""), "***")
log.info("Engine created  url=%s", _safe_url)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    """
    FastAPI dependency — yields a DB session for one request, then closes it.

    Lifecycle visible in logs:
      [cloudnotes.db] SESSION OPEN
        ... SQLAlchemy queries fire here ...
      [cloudnotes.db] SESSION CLOSE
    """
    log.debug("SESSION OPEN")
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
        log.debug("SESSION CLOSE")
