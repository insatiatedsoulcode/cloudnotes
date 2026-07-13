from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    DATABASE_URL: str = "postgresql://postgres:postgres@db:5432/cloudnotes"
    APP_ENV: str = "development"
    SECRET_KEY: str = "change-me-in-production"
    JWT_EXPIRE_MINUTES: int = 15           # access token — short-lived, not revocable
    REFRESH_TOKEN_EXPIRE_DAYS: int = 30   # refresh token — long-lived, stored in DB
    REDIS_URL: str = "redis://localhost:6379"

    # Rate limiting (F-02). On by default. Set False ONLY for load testing, where
    # the limiter would otherwise reject synthetic traffic from a single host —
    # you want to measure the app, not the limiter. Never disable in production.
    RATE_LIMIT_ENABLED: bool = True

    # Email / SMTP — defaults match MailHog (local dev mock)
    SMTP_HOST: str = "localhost"
    SMTP_PORT: int = 1025
    SMTP_USER: str = ""
    SMTP_PASS: str = ""
    EMAIL_FROM: str = "noreply@cloudnotes.local"
    APP_BASE_URL: str = "http://localhost:8000"

    # File storage — swap to "s3" when ready (F-10b)
    STORAGE_BACKEND: str = "local"
    UPLOADS_DIR: str = "./uploads"

    # Logging — "text" for human-readable dev output; "json" for CloudWatch / Datadog
    LOG_FORMAT: str = "text"

    # Comma-separated list of allowed CORS origins.
    # Production: set to your actual frontend domain, e.g. "https://app.cloudnotes.com"
    # Local dev:  "http://localhost:3000,http://localhost"
    CORS_ORIGINS: str = "http://localhost:3000,http://localhost"

    # Set True in local .env so new registrations skip email verification.
    # Never set in production — verification protects against fake accounts.
    AUTO_VERIFY_EMAILS: bool = False

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


settings = Settings()
